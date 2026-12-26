//! The background check for new mail (Android). The Kotlin side's
//! WorkManager job runs it about every 15 minutes, as the system allows,
//! while the app isn't open: it asks each account for unread Inbox mail
//! that arrived since the last check and returns what to notify. When
//! scheduled mail (Send later) is due, a job set for that time also sends
//! it (see `crate::scheduled`). Kept in `background.json` between runs:
//! whether new mail is notified, the notifications' texts (in the UI's
//! language), this app's device id and the times scheduled mail is due
//! (no content), and per account when it last checked, which messages it
//! notified (ids only) and, for IMAP accounts, the Inbox's highest UID it
//! saw.
//!
//! The app and up to two jobs (the regular check and the one for scheduled
//! mail) may want the file at the same time: only one check runs at a
//! time, and everybody changes only their own part of the file.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::imap::{self, ImapAccount, ImapAuth, InboxMark, Login, Secret};
use crate::oauth::providers::{Provider, TokenResponse};
use crate::scheduled::{self, Run, iso_utc, parse_iso_utc};
use crate::vault::{Accounts, StoredAccount, Vault};

const FILE: &str = "background.json";
/// Message ids remembered per account (so nothing is notified twice).
const MAX_NOTIFIED: usize = 200;
/// Messages asked for per account and check.
const MAX_PER_CHECK: usize = 10;
/// More new messages than this make one notification for the account.
const GROUP_ABOVE: usize = 3;
/// Mail received this long before the last check still counts (clocks
/// differ, and servers list mail a moment after receiving it).
const MARGIN_MS: u64 = 5 * 60 * 1000;
/// Scheduled mail that keeps failing (or an account that can't be reached)
/// is left to the app after this long.
const GIVE_UP_MS: u64 = 24 * 60 * 60 * 1000;
/// Drafts remembered per account that must not be sent again.
const MAX_SETTLED: usize = 50;

/// One check at a time: two would send the same mail twice.
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Held while the file is read, changed and written.
static FILE_LOCK: Mutex<()> = Mutex::new(());

/// The notifications' texts, in the UI's language.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Texts {
    /// For several new messages; `{count}` is replaced ("3 new messages").
    pub new_messages: String,
    /// For a message without a subject.
    pub no_subject: String,
    /// For a scheduled mail sent; `{subject}` is replaced.
    #[serde(default)]
    pub scheduled_sent: String,
    /// For snoozed mail that came back; `{subject}` is replaced.
    #[serde(default)]
    pub snooze_back: String,
    /// For a scheduled mail that may have been sent; `{subject}` is replaced.
    #[serde(default)]
    pub scheduled_unsure: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    /// New mail is notified.
    enabled: bool,
    texts: Texts,
    #[serde(default)]
    accounts: BTreeMap<String, Seen>,
    /// This app's id for Send later (see `src/state/device.ts`).
    #[serde(default)]
    device: String,
    /// When scheduled mail is due (epoch ms), as the app last knew.
    #[serde(default)]
    sends: Vec<u64>,
    /// Microsoft accounts whose Inbox is split (Focused Inbox): only
    /// Focused mail counts as new.
    #[serde(default)]
    focused: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Seen {
    /// When it last checked (epoch ms); 0: never.
    checked: u64,
    /// Message ids notified, oldest first.
    notified: Vec<String>,
    /// IMAP: where the last check got to in the Inbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    inbox: Option<InboxMark>,
    /// IMAP: drafts that look scheduled but went out (or may have) and
    /// couldn't be put away, oldest first (see `imap::send_due`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    settled: Vec<String>,
}

impl Seen {
    /// Notes messages that need no notification any more.
    fn add_notified(&mut self, ids: impl IntoIterator<Item = String>) {
        for id in ids {
            if !self.notified.contains(&id) {
                self.notified.push(id);
            }
        }
        let excess = self.notified.len().saturating_sub(MAX_NOTIFIED);
        self.notified.drain(..excess);
    }

    /// Takes over what the app noted in `other` while a check ran.
    fn merge(&mut self, other: Seen) {
        self.checked = self.checked.max(other.checked);
        self.add_notified(other.notified);
    }
}

fn load(dir: &Path) -> State {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Written next to the file first: the system may end a job at any time,
/// and half a file would be none.
fn save(dir: &Path, state: &State) -> Result<(), String> {
    let bytes = serde_json::to_vec(state).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let new = dir.join(format!("{FILE}.new"));
    std::fs::write(&new, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&new, dir.join(FILE)).map_err(|e| e.to_string())
}

/// Changes the kept state: `change` gets it as it is right now.
fn update(dir: &Path, change: impl FnOnce(&mut State)) -> Result<State, String> {
    let _one = FILE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let mut state = load(dir);
    change(&mut state);
    save(dir, &state)?;
    Ok(state)
}

/// Turns notifying new mail on or off (from the UI's settings), and
/// which accounts' Inbox is split (`focused`).
pub fn configure(
    dir: &Path,
    enabled: bool,
    texts: Texts,
    device: String,
    focused: Vec<String>,
) -> Result<(), String> {
    update(dir, |state| {
        state.enabled = enabled;
        state.texts = texts;
        state.device = device;
        state.focused = focused;
    })
    .map(|_| ())
}

/// When scheduled mail is due (from the app); the next time to check.
pub fn set_sends(dir: &Path, mut sends: Vec<u64>, now: u64) -> Result<Option<u64>, String> {
    sends.sort_unstable();
    let state = update(dir, |state| state.sends = sends)?;
    Ok(next_send_of(&state.sends, now))
}

/// The next time a job should send scheduled mail, if any.
pub fn next_send(dir: &Path, now: u64) -> Option<u64> {
    next_send_of(&load(dir).sends, now)
}

/// A time that's past is tried again: after others' grace period (another
/// action0 may have scheduled it), then, as long as something fails, ever
/// more rarely.
fn next_send_of(sends: &[u64], now: u64) -> Option<u64> {
    sends
        .iter()
        .map(|&at| {
            if at > now {
                at
            } else {
                now + ((now - at) / 2).max(scheduled::OTHERS_WAIT_MS)
            }
        })
        .min()
}

/// The app looked at an account's mail itself: `known` are the ids of
/// unread Inbox mail it has (the user sees it there), so the next check
/// only notifies what comes after that.
pub fn synced(dir: &Path, key: &str, known: Vec<String>, now: u64) -> Result<(), String> {
    if !load(dir).enabled {
        return Ok(());
    }
    update(dir, |state| {
        let seen = state.accounts.entry(key.to_string()).or_default();
        seen.checked = seen.checked.max(now);
        seen.add_notified(known);
    })
    .map(|_| ())
}

/// A notification to show; tapping it opens `url`.
#[derive(Debug, PartialEq, Serialize)]
pub struct Notice {
    pub tag: String,
    pub title: String,
    pub body: String,
    pub url: String,
}

/// A new message, as much as a notification needs.
#[derive(Debug, PartialEq)]
struct NewMail {
    id: String,
    from: String,
    subject: String,
    /// Epoch ms.
    received: u64,
}

/// Where the providers are (tests use a local server).
pub struct Apis {
    pub gmail: String,
    pub google_calendar: String,
    pub graph: String,
    pub microsoft_token: String,
}

impl Default for Apis {
    fn default() -> Self {
        Self {
            gmail: "https://gmail.googleapis.com/gmail/v1/users/me/".into(),
            google_calendar: "https://www.googleapis.com/calendar/v3/".into(),
            graph: "https://graph.microsoft.com/v1.0/me/".into(),
            microsoft_token: Provider::Microsoft.token_endpoint().into(),
        }
    }
}

/// Checks every account. `google_tokens`: access tokens of the Google
/// accounts by account id (from Play services; without one, the account
/// is skipped). `imap`: the IMAP accounts' vault (Yahoo/AOL refresh tokens
/// rotate, so it's written too). An account seen for the first time only
/// starts counting. An account whose check fails is tried again next time
/// from where it was; so is scheduled mail that couldn't be sent, or an
/// account that couldn't be looked through for it.
pub async fn check(
    http: &reqwest::Client,
    dir: &Path,
    accounts: &Accounts,
    imap: Option<&Vault<ImapAccount>>,
    google_tokens: &HashMap<String, String>,
    now: u64,
    apis: &Apis,
) -> Vec<Notice> {
    let _one = RUNNING.lock().await;
    let mut state = load(dir);
    let texts = state.texts.clone();
    let device = state.device.clone();
    // Scheduled mail is due: drafts are looked through for it.
    let sending = state.sends.iter().any(|at| *at <= now);
    if !state.enabled && !sending {
        return Vec::new();
    }
    let mut notices = Vec::new();
    // Every account was looked through for scheduled mail, without trouble.
    let mut complete = true;
    for (key, account) in accounts {
        let token = match account.provider {
            Provider::Google => google_tokens.get(key).cloned(),
            Provider::Microsoft => microsoft_token(http, apis, account).await.ok(),
        };
        let Some(token) = token else {
            complete = false;
            continue;
        };
        if sending {
            let (sent, back) = match account.provider {
                Provider::Google => (
                    scheduled::gmail_send_due(http, &apis.gmail, &token, &device, now).await,
                    scheduled::gmail_wake_due(http, &apis.gmail, &token, now).await,
                ),
                Provider::Microsoft => (
                    scheduled::graph_send_due(http, &apis.graph, &token, &device, now).await,
                    scheduled::graph_wake_due(http, &apis.graph, &token, now).await,
                ),
            };
            let (sent, back) = (Run::of(sent), Run::of(back));
            complete &= !sent.failed && !back.failed;
            notices.extend(run_notices(key, &account.email, &sent, &back, &texts));
        }
        if !state.enabled {
            continue;
        }
        let focused_only = state.focused.contains(key);
        let seen = state.accounts.entry(key.clone()).or_default();
        if seen.checked == 0 {
            seen.checked = now;
            continue;
        }
        let since = seen.checked.saturating_sub(MARGIN_MS);
        let found = match account.provider {
            Provider::Google => gmail_new(http, apis, &token, since).await,
            Provider::Microsoft => graph_new(http, apis, &token, since, focused_only).await,
        };
        let Ok(found) = found else { continue };
        let fresh: Vec<NewMail> = found
            .into_iter()
            .filter(|mail| mail.received >= since && !seen.notified.contains(&mail.id))
            .collect();
        seen.checked = now;
        notices.extend(notify(key, &account.email, seen, fresh, &texts));
    }
    let imap_accounts = imap.map(Vault::all).unwrap_or_default();
    for (key, account) in &imap_accounts {
        let seen = state.accounts.entry(key.clone()).or_default();
        let checked = imap_check(
            http,
            imap,
            key,
            account,
            seen,
            ImapWork {
                notify: state.enabled,
                send: sending.then_some((device.as_str(), now)),
            },
        )
        .await;
        let Ok(ImapChecked {
            new_mail,
            sent,
            back,
        }) = checked
        else {
            complete = false;
            continue;
        };
        complete &= !sent.failed && !back.failed;
        notices.extend(run_notices(key, &account.address, &sent, &back, &texts));
        let Some((found, mark)) = new_mail else {
            continue;
        };
        let first = seen
            .inbox
            .is_none_or(|before| before.validity != mark.validity);
        seen.inbox = Some(mark);
        seen.checked = now;
        if first {
            continue;
        }
        let fresh: Vec<NewMail> = found
            .into_iter()
            .filter(|mail| !seen.notified.contains(&mail.id))
            .collect();
        notices.extend(notify(key, &account.address, seen, fresh, &texts));
    }
    // Accounts that are gone are forgotten.
    state
        .accounts
        .retain(|key, _| accounts.contains_key(key) || imap_accounts.contains_key(key));
    // Done with what was due: after others' grace period, once nothing
    // failed. The app may have changed the rest meanwhile.
    let done =
        |at: u64| now >= at + scheduled::OTHERS_WAIT_MS && (complete || now >= at + GIVE_UP_MS);
    let _ = update(dir, |kept| {
        let meanwhile = std::mem::replace(&mut kept.accounts, state.accounts);
        for (key, seen) in meanwhile {
            if let Some(account) = kept.accounts.get_mut(&key) {
                account.merge(seen);
            }
        }
        kept.sends.retain(|at| !done(*at));
    });
    notices
}

/// The notifications for what went on with an account's scheduled and
/// snoozed mail.
fn run_notices(key: &str, email: &str, sent: &Run, back: &Run, texts: &Texts) -> Vec<Notice> {
    [
        (&sent.subjects, Done::Sent),
        (&sent.unsure, Done::Unsure),
        (&back.subjects, Done::Back),
    ]
    .into_iter()
    .flat_map(|(subjects, done)| sent_notices(key, email, subjects, done, texts))
    .collect()
}

/// What went on with mail in the background.
#[derive(Clone, Copy)]
enum Done {
    /// Scheduled mail went out.
    Sent,
    /// Scheduled mail may have gone out.
    Unsure,
    /// Snoozed mail came back.
    Back,
}

/// Notifications for mail something went on with.
fn sent_notices(
    key: &str,
    email: &str,
    subjects: &[String],
    done: Done,
    texts: &Texts,
) -> Vec<Notice> {
    let (text, kind) = match done {
        Done::Sent => (&texts.scheduled_sent, "sent"),
        Done::Unsure => (&texts.scheduled_unsure, "unsure"),
        Done::Back => (&texts.snooze_back, "back"),
    };
    if text.is_empty() {
        return Vec::new();
    }
    subjects
        .iter()
        .enumerate()
        .map(|(index, subject)| Notice {
            tag: format!("{key}/{kind}/{index}"),
            title: email.to_string(),
            body: text.replace(
                "{subject}",
                if subject.trim().is_empty() {
                    &texts.no_subject
                } else {
                    subject
                },
            ),
            url: format!(
                "action0://open?account={}",
                percent_encoding::utf8_percent_encode(key, percent_encoding::NON_ALPHANUMERIC)
            ),
        })
        .collect()
}

/// Notes `fresh` as notified and makes its notifications.
fn notify(
    key: &str,
    email: &str,
    seen: &mut Seen,
    fresh: Vec<NewMail>,
    texts: &Texts,
) -> Vec<Notice> {
    seen.add_notified(fresh.iter().map(|mail| mail.id.clone()));
    notices_for(key, email, &fresh, texts)
}

/// What an IMAP account's check does.
struct ImapWork<'a> {
    /// Look for new mail.
    notify: bool,
    /// Send scheduled mail that's due: this app's device id and the time.
    send: Option<(&'a str, u64)>,
}

/// What an IMAP account's check found.
struct ImapChecked {
    /// Unread Inbox mail that's new, and where the check got to; `None` if
    /// it didn't look, or couldn't.
    new_mail: Option<(Vec<NewMail>, InboxMark)>,
    sent: Run,
    back: Run,
}

/// What an IMAP account signs in with, and whether it's a bearer token:
/// its password, or for Yahoo/AOL a new access token (a refresh token that
/// rotated is kept in the vault).
pub(crate) async fn imap_secret(
    http: &reqwest::Client,
    vault: Option<&Vault<ImapAccount>>,
    key: &str,
    account: &ImapAccount,
) -> Result<(String, bool), imap::MailServerError> {
    match &account.auth {
        ImapAuth::Password { password } => Ok((password.clone(), false)),
        ImapAuth::OAuth { .. } => {
            let tokens = imap::renew_access(http, account).await?;
            if let (Some(rotated), Some(vault)) = (tokens.refresh_token, vault) {
                vault.update(key, |kept| {
                    if let ImapAuth::OAuth { refresh_token, .. } = &mut kept.auth {
                        *refresh_token = rotated;
                    }
                });
            }
            Ok((tokens.access_token, true))
        }
    }
}

/// An IMAP account: due scheduled mail sent, snoozed mail brought back,
/// and unread Inbox mail with UIDs after the last check's (the newest
/// [`MAX_PER_CHECK`]). Drafts that must not be sent again are noted in
/// `seen`.
async fn imap_check(
    http: &reqwest::Client,
    vault: Option<&Vault<ImapAccount>>,
    key: &str,
    account: &ImapAccount,
    seen: &mut Seen,
    work: ImapWork<'_>,
) -> Result<ImapChecked, imap::MailServerError> {
    let (secret, bearer) = imap_secret(http, vault, key, account).await?;
    let secret = if bearer {
        Secret::Bearer(&secret)
    } else {
        Secret::Password(&secret)
    };
    let login = Login {
        server: &account.settings.imap,
        username: &account.settings.username,
        secret,
    };
    let tls = imap::tls::Connector::new(account.pinned.as_deref())?;
    let mut session = imap::session::connect(&login, &tls).await?;
    let (mut sent, mut back) = (Run::default(), Run::default());
    if let Some((device, now)) = work.send {
        back = Run::of(imap::wake_due(&mut session, now).await);
        let smtp = Login {
            server: &account.settings.smtp,
            username: &account.settings.username,
            secret,
        };
        let due = imap::send_due(
            &mut session,
            &smtp,
            &tls,
            saves_sent(&account.settings.smtp.host),
            device,
            now,
            &mut seen.settled,
        );
        sent = Run::of(due.await);
        let excess = seen.settled.len().saturating_sub(MAX_SETTLED);
        seen.settled.drain(..excess);
    }
    let new_mail = if work.notify {
        imap::new_unread(&mut session, seen.inbox, MAX_PER_CHECK)
            .await
            .ok()
    } else {
        None
    };
    session.logout().await;
    let new_mail = new_mail.map(|(found, mark)| {
        let mail = found
            .into_iter()
            .map(|unread| NewMail {
                id: unread.id,
                from: unread.from,
                subject: unread.subject,
                received: u64::try_from(unread.received).unwrap_or_default(),
            })
            .collect();
        (mail, mark)
    });
    Ok(ImapChecked {
        new_mail,
        sent,
        back,
    })
}

/// The SMTP server keeps a copy of sent mail itself (Gmail), like
/// `SAVES_SENT` in `src/providers/imap/module.ts`.
fn saves_sent(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    ["gmail.com", "googlemail.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

fn notices_for(key: &str, email: &str, mail: &[NewMail], texts: &Texts) -> Vec<Notice> {
    let enc = |text: &str| {
        percent_encoding::utf8_percent_encode(text, percent_encoding::NON_ALPHANUMERIC).to_string()
    };
    if mail.len() > GROUP_ABOVE {
        return vec![Notice {
            tag: format!("{key}/new"),
            title: email.to_string(),
            body: texts
                .new_messages
                .replace("{count}", &mail.len().to_string()),
            url: format!("action0://open?account={}", enc(key)),
        }];
    }
    mail.iter()
        .map(|mail| Notice {
            tag: format!("{key}/{}", mail.id),
            title: mail.from.clone(),
            body: if mail.subject.trim().is_empty() {
                texts.no_subject.clone()
            } else {
                mail.subject.clone()
            },
            url: format!(
                "action0://open?account={}&message={}",
                enc(key),
                enc(&mail.id)
            ),
        })
        .collect()
}

/// A sender as a notification shows it: the name, else the address.
pub(crate) fn sender(name: Option<&str>, address: &str) -> String {
    match name.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => name.trim_matches('"').to_string(),
        None => address.to_string(),
    }
}

/// `"Anna Berger" <anna@example.org>` → `Anna Berger`.
pub(crate) fn from_header(value: &str) -> String {
    match value.split_once('<') {
        Some((name, address)) => sender(Some(name), address.trim_end_matches('>')),
        None => value.trim().to_string(),
    }
}

pub(crate) async fn get_json<T: serde::de::DeserializeOwned>(
    http: &reqwest::Client,
    url: &str,
    token: &str,
) -> Result<T, String> {
    send_json(http.get(url).bearer_auth(token)).await
}

pub(crate) async fn send_json<T: serde::de::DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, String> {
    let response = request.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    response.json().await.map_err(|e| e.to_string())
}

/// Gmail: unread Inbox mail received after `since`, with sender and subject.
async fn gmail_new(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    since: u64,
) -> Result<Vec<NewMail>, String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        messages: Vec<Id>,
    }
    #[derive(Deserialize)]
    struct Id {
        id: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Message {
        id: String,
        internal_date: String,
        payload: Payload,
    }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(default)]
        headers: Vec<Header>,
    }
    #[derive(Deserialize)]
    struct Header {
        name: String,
        value: String,
    }

    let mut list =
        url::Url::parse(&format!("{}messages", apis.gmail)).map_err(|e| e.to_string())?;
    list.query_pairs_mut()
        .append_pair("q", &format!("in:inbox is:unread after:{}", since / 1000))
        .append_pair("maxResults", &MAX_PER_CHECK.to_string());
    let ids: List = get_json(http, list.as_str(), token).await?;
    let mut found = Vec::new();
    for Id { id } in ids.messages {
        let url = format!(
            "{}messages/{id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject",
            apis.gmail
        );
        let message: Message = get_json(http, &url, token).await?;
        let header = |name: &str| {
            message
                .payload
                .headers
                .iter()
                .find(|header| header.name.eq_ignore_ascii_case(name))
                .map(|header| header.value.clone())
                .unwrap_or_default()
        };
        found.push(NewMail {
            from: from_header(&header("From")),
            subject: header("Subject"),
            received: message.internal_date.parse().unwrap_or_default(),
            id: message.id,
        });
    }
    Ok(found)
}

/// A Microsoft access token from the refresh token in the vault. (The new
/// refresh token Microsoft hands out isn't kept: the app keeps its own, and
/// earlier ones stay valid until they expire.)
pub(crate) async fn microsoft_token(
    http: &reqwest::Client,
    apis: &Apis,
    account: &StoredAccount,
) -> Result<String, String> {
    let form =
        Provider::Microsoft.refresh_form(&account.client, &account.refresh_token, &account.scopes);
    let response = http
        .post(&apis.microsoft_token)
        .form(&form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let tokens: TokenResponse = response.json().await.map_err(|e| e.to_string())?;
    Ok(tokens.access_token)
}

/// Graph: unread Inbox mail received after `since` (`focused_only`: of a
/// split Inbox only Focused's).
async fn graph_new(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    since: u64,
    focused_only: bool,
) -> Result<Vec<NewMail>, String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        value: Vec<Message>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Message {
        id: String,
        #[serde(default)]
        subject: Option<String>,
        #[serde(default)]
        from: Option<From>,
        received_date_time: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct From {
        email_address: Address,
    }
    #[derive(Deserialize)]
    struct Address {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        address: Option<String>,
    }

    let mut url = url::Url::parse(&format!("{}mailFolders/inbox/messages", apis.graph))
        .map_err(|e| e.to_string())?;
    // Graph wants the $orderby property first in $filter.
    url.query_pairs_mut()
        .append_pair(
            "$filter",
            &format!(
                "receivedDateTime gt {} and isRead eq false{}",
                iso_utc(since),
                if focused_only {
                    " and inferenceClassification eq 'focused'"
                } else {
                    ""
                }
            ),
        )
        .append_pair("$orderby", "receivedDateTime desc")
        .append_pair("$top", &MAX_PER_CHECK.to_string())
        .append_pair("$select", "id,subject,from,receivedDateTime");
    // The ids the app uses (they stay when a message moves).
    let request = http
        .get(url)
        .bearer_auth(token)
        .header("Prefer", "IdType=\"ImmutableId\"");
    let list: List = send_json(request).await?;
    Ok(list
        .value
        .into_iter()
        .map(|message| {
            let (name, address) = message
                .from
                .map(|from| (from.email_address.name, from.email_address.address))
                .unwrap_or_default();
            NewMail {
                from: sender(name.as_deref(), address.as_deref().unwrap_or_default()),
                subject: message.subject.unwrap_or_default(),
                received: parse_iso_utc(&message.received_date_time).unwrap_or_default(),
                id: message.id,
            }
        })
        .collect())
}

/// The JNI entry points the Kotlin side's background job calls.
#[cfg(target_os = "android")]
pub(crate) mod jni_entry {
    use std::collections::HashMap;
    use std::path::PathBuf;

    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use jni::JNIEnv;
    use jni::objects::{JClass, JString};
    use jni::sys::jstring;
    use serde::Serialize;

    use crate::vault::{FixedKey, Vault};

    pub(crate) fn text(env: &mut JNIEnv, value: &JString) -> String {
        env.get_string(value).map(Into::into).unwrap_or_default()
    }

    pub(crate) fn answer(env: &mut JNIEnv, json: String) -> jstring {
        env.new_string(json)
            .map(|value| value.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }

    pub(crate) fn vault(dir: &str, key: &str) -> Option<Vault> {
        let key = STANDARD.decode(key).ok()?;
        let vault = Vault::open(PathBuf::from(dir).join("accounts.vault"), &FixedKey(key));
        vault.persistent().then_some(vault)
    }

    /// The IMAP accounts' vault, with the same key.
    pub(crate) fn imap_vault(dir: &str, key: &str) -> Option<Vault<crate::imap::ImapAccount>> {
        let key = STANDARD.decode(key).ok()?;
        let vault = Vault::open(PathBuf::from(dir).join("imap.vault"), &FixedKey(key));
        vault.persistent().then_some(vault)
    }

    #[derive(Serialize)]
    struct Account {
        key: String,
        provider: crate::oauth::providers::Provider,
        email: String,
        scopes: Vec<String>,
    }

    /// The signed-in accounts (no tokens): `[{key, provider, email, scopes}]`.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_accounts<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
        key: JString<'local>,
    ) -> jstring {
        let (dir, key) = (text(&mut env, &dir), text(&mut env, &key));
        let json = std::panic::catch_unwind(|| {
            let accounts: Vec<Account> = vault(&dir, &key)
                .map(|vault| vault.all())
                .unwrap_or_default()
                .into_iter()
                .map(|(key, account)| Account {
                    key,
                    provider: account.provider,
                    email: account.email,
                    scopes: account.scopes,
                })
                .collect();
            serde_json::to_string(&accounts).unwrap_or_else(|_| "[]".into())
        })
        .unwrap_or_else(|_| "[]".into());
        answer(&mut env, json)
    }

    /// When the next job should send scheduled mail (epoch ms), or -1.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_nextSend<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
    ) -> jni::sys::jlong {
        let dir = text(&mut env, &dir);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or_default();
        super::next_send(&PathBuf::from(&dir), now)
            .and_then(|at| i64::try_from(at).ok())
            .unwrap_or(-1)
    }

    /// One check: the notifications to show, `[{tag, title, body, url}]`.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_check<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
        key: JString<'local>,
        google_tokens: JString<'local>,
    ) -> jstring {
        let (dir, key) = (text(&mut env, &dir), text(&mut env, &key));
        let tokens = text(&mut env, &google_tokens);
        let json = std::panic::catch_unwind(|| {
            // The job may run without the app (and so without its setup).
            let _ = rustls::crypto::ring::default_provider().install_default();
            let Some(vault) = vault(&dir, &key) else {
                return "[]".to_string();
            };
            let imap = imap_vault(&dir, &key);
            let tokens: HashMap<String, String> = serde_json::from_str(&tokens).unwrap_or_default();
            let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return "[]".to_string();
            };
            let http = crate::net::http_client();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or_default();
            let notices = runtime.block_on(super::check(
                &http,
                &PathBuf::from(&dir),
                &vault.all(),
                imap.as_ref(),
                &tokens,
                now,
                &super::Apis::default(),
            ));
            serde_json::to_string(&notices).unwrap_or_else(|_| "[]".into())
        })
        .unwrap_or_else(|_| "[]".into());
        answer(&mut env, json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::providers::Client;
    use wiremock::matchers::{header, method, path, query_param, query_param_contains};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const NOW: u64 = 1_792_000_000_000;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("action0-bg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn texts() -> Texts {
        Texts {
            new_messages: "{count} new messages".into(),
            no_subject: "(no subject)".into(),
            scheduled_sent: "Sent “{subject}”".into(),
            snooze_back: "Back: {subject}".into(),
            scheduled_unsure: "Maybe sent “{subject}”".into(),
        }
    }

    fn account(provider: Provider, email: &str) -> StoredAccount {
        StoredAccount {
            provider,
            client: Client {
                id: "client".into(),
                secret: None,
            },
            refresh_token: "refresh".into(),
            scopes: vec!["scope".into()],
            email: email.into(),
            tenant: None,
        }
    }

    /// A client, with the crypto provider the app installs at start.
    fn http() -> reqwest::Client {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::new()
    }

    fn apis(server: &MockServer) -> Apis {
        Apis {
            gmail: format!("{}/gmail/", server.uri()),
            google_calendar: format!("{}/calendar/", server.uri()),
            graph: format!("{}/graph/", server.uri()),
            microsoft_token: format!("{}/token", server.uri()),
        }
    }

    async fn gmail_message(
        server: &MockServer,
        id: &str,
        from: &str,
        subject: &str,
        received: u64,
    ) {
        Mock::given(method("GET"))
            .and(path(format!("/gmail/messages/{id}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id": id,
                "internalDate": received.to_string(),
                "payload": { "headers": [
                    { "name": "From", "value": from },
                    { "name": "Subject", "value": subject },
                ]},
            })))
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn notifies_new_gmail_once_and_starts_counting_for_new_accounts() {
        let dir = temp_dir("gmail");
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages"))
            .and(query_param(
                "q",
                format!("in:inbox is:unread after:{}", (NOW - MARGIN_MS) / 1000),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                serde_json::json!({ "messages": [{ "id": "m1" }, { "id": "old" }] }),
            ))
            .mount(&server)
            .await;
        gmail_message(
            &server,
            "m1",
            "\"Anna Berger\" <anna@example.org>",
            "Lunch?",
            NOW + 1000,
        )
        .await;
        gmail_message(&server, "old", "bob@example.org", "", NOW - MARGIN_MS - 1).await;

        let http = http();
        let accounts: Accounts = [(
            "gmail:me@example.com".to_string(),
            account(Provider::Google, "me@example.com"),
        )]
        .into();
        let tokens: HashMap<String, String> =
            [("gmail:me@example.com".to_string(), "t".to_string())].into();

        // The first time only notes when.
        assert!(
            check(&http, &dir, &accounts, None, &tokens, NOW, &apis(&server))
                .await
                .is_empty()
        );
        let later = NOW + 15 * 60 * 1000;
        let notices = check(&http, &dir, &accounts, None, &tokens, later, &apis(&server)).await;
        assert_eq!(
            notices,
            vec![Notice {
                tag: "gmail:me@example.com/m1".into(),
                title: "Anna Berger".into(),
                body: "Lunch?".into(),
                url: "action0://open?account=gmail%3Ame%40example%2Ecom&message=m1".into(),
            }]
        );
        // Already notified: not again.
        let again = check(
            &http,
            &dir,
            &accounts,
            None,
            &tokens,
            later + 1000,
            &apis(&server),
        )
        .await;
        assert!(again.is_empty());
    }

    #[tokio::test]
    async fn sends_due_scheduled_mail_with_notifications_off() {
        let dir = temp_dir("send-later");
        configure(&dir, false, texts(), "phone".into(), Vec::new()).unwrap();
        // Nothing due: no job, and nothing asked.
        assert_eq!(set_sends(&dir, vec![], NOW).unwrap(), None);
        let server = MockServer::start().await;
        let http = http();
        let accounts: Accounts = [(
            "gmail:me@example.com".to_string(),
            account(Provider::Google, "me@example.com"),
        )]
        .into();
        let tokens: HashMap<String, String> =
            [("gmail:me@example.com".to_string(), "t".to_string())].into();
        let due = NOW + 60 * 60 * 1000;
        assert_eq!(set_sends(&dir, vec![due], NOW).unwrap(), Some(due));
        assert!(
            check(&http, &dir, &accounts, None, &tokens, NOW, &apis(&server))
                .await
                .is_empty()
        );
        assert!(server.received_requests().await.unwrap().is_empty());

        let marker = format!("{}; by=phone", scheduled::iso_utc(due));
        Mock::given(method("GET"))
            .and(path("/gmail/drafts"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "drafts": [{ "id": "d1", "message": { "id": "m1" } }],
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages/m1"))
            .and(query_param("format", "metadata"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "payload": { "headers": [
                    { "name": "X-Action0-Send-At", "value": marker },
                    { "name": "Subject", "value": "Report" },
                ] },
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages/m1"))
            .and(query_param("format", "raw"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({ "raw": "U3ViamVjdDogUmVwb3J0DQoNCkhp" })),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gmail/drafts/send"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "s1" })),
            )
            .expect(1)
            .mount(&server)
            .await;
        let notices = check(&http, &dir, &accounts, None, &tokens, due, &apis(&server)).await;
        assert_eq!(
            notices
                .iter()
                .map(|notice| notice.body.as_str())
                .collect::<Vec<_>>(),
            vec!["Sent “Report”"]
        );
        // Once others' grace period is over, nothing's left to do.
        assert_eq!(next_send(&dir, due), Some(due + scheduled::OTHERS_WAIT_MS));
        empty_gmail(&server, true).await;
        check(
            &http,
            &dir,
            &accounts,
            None,
            &tokens,
            due + scheduled::OTHERS_WAIT_MS,
            &apis(&server),
        )
        .await;
        assert_eq!(next_send(&dir, due + scheduled::OTHERS_WAIT_MS), None);
    }

    #[tokio::test]
    async fn leaves_out_mail_the_app_already_showed() {
        let dir = temp_dir("shown");
        let (accounts, tokens) = gmail_account();
        let key = "gmail:me@example.com";
        // Notes nothing while notifications are off.
        synced(&dir, key, vec!["m1".into()], NOW).unwrap();
        assert!(load(&dir).accounts.is_empty());
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();

        // The app was open for an hour; "seen" came in just before it closed.
        let closed = NOW + 60 * MINUTE;
        synced(&dir, key, vec!["seen".into()], NOW).unwrap();
        synced(&dir, key, vec!["seen".into()], closed).unwrap();
        assert_eq!(load(&dir).accounts[key].notified, vec!["seen"]);

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages"))
            .and(query_param(
                "q",
                format!("in:inbox is:unread after:{}", (closed - MARGIN_MS) / 1000),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                serde_json::json!({ "messages": [{ "id": "new" }, { "id": "seen" }] }),
            ))
            .mount(&server)
            .await;
        for id in ["seen", "new"] {
            gmail_message(&server, id, "bob@example.org", "Hi", closed - MINUTE).await;
        }
        let later = closed + 15 * MINUTE;
        let notices = check(
            &http(),
            &dir,
            &accounts,
            None,
            &tokens,
            later,
            &apis(&server),
        )
        .await;
        let tags: Vec<_> = notices.into_iter().map(|notice| notice.tag).collect();
        assert_eq!(tags, vec!["gmail:me@example.com/new"]);
    }

    #[tokio::test]
    async fn groups_many_messages_and_reads_graph() {
        let dir = temp_dir("graph");
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/token"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({ "access_token": "a" })),
            )
            .mount(&server)
            .await;
        let messages: Vec<_> = (0..5)
            .map(|i| {
                serde_json::json!({
                    "id": format!("g{i}"),
                    "subject": "Hi",
                    "from": { "emailAddress": { "name": "Max", "address": "max@contoso.com" } },
                    "receivedDateTime": iso_utc(NOW + 60_000),
                })
            })
            .collect();
        Mock::given(method("GET"))
            .and(path("/graph/mailFolders/inbox/messages"))
            .and(header("Prefer", "IdType=\"ImmutableId\""))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(serde_json::json!({ "value": messages })),
            )
            .mount(&server)
            .await;

        let http = http();
        let accounts: Accounts = [(
            "microsoft:max@contoso.com".to_string(),
            account(Provider::Microsoft, "max@contoso.com"),
        )]
        .into();
        let none = HashMap::new();
        check(&http, &dir, &accounts, None, &none, NOW, &apis(&server)).await;
        let notices = check(
            &http,
            &dir,
            &accounts,
            None,
            &none,
            NOW + 900_000,
            &apis(&server),
        )
        .await;
        assert_eq!(
            notices,
            vec![Notice {
                tag: "microsoft:max@contoso.com/new".into(),
                title: "max@contoso.com".into(),
                body: "5 new messages".into(),
                url: "action0://open?account=microsoft%3Amax%40contoso%2Ecom".into(),
            }]
        );
    }

    #[tokio::test]
    async fn counts_only_focused_mail_of_a_split_inbox() {
        let dir = temp_dir("focused");
        let key = "microsoft:max@contoso.com";
        configure(&dir, true, texts(), "phone".into(), vec![key.into()]).unwrap();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/token"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({ "access_token": "a" })),
            )
            .mount(&server)
            .await;
        // Only a request for Focused mail gets an answer.
        Mock::given(method("GET"))
            .and(path("/graph/mailFolders/inbox/messages"))
            .and(query_param_contains(
                "$filter",
                "and inferenceClassification eq 'focused'",
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "value": [{
                    "id": "f1",
                    "subject": "Planning",
                    "from": { "emailAddress": { "name": "Max", "address": "max@contoso.com" } },
                    "receivedDateTime": iso_utc(NOW + 60_000),
                }],
            })))
            .mount(&server)
            .await;

        let http = http();
        let accounts: Accounts = [(
            key.to_string(),
            account(Provider::Microsoft, "max@contoso.com"),
        )]
        .into();
        let none = HashMap::new();
        check(&http, &dir, &accounts, None, &none, NOW, &apis(&server)).await;
        let notices = check(
            &http,
            &dir,
            &accounts,
            None,
            &none,
            NOW + 900_000,
            &apis(&server),
        )
        .await;
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].body, "Planning");
    }

    #[tokio::test]
    async fn does_nothing_while_off_or_without_a_token() {
        let dir = temp_dir("off");
        let server = MockServer::start().await;
        let http = http();
        let accounts: Accounts = [(
            "gmail:me@example.com".to_string(),
            account(Provider::Google, "me@example.com"),
        )]
        .into();
        assert!(
            check(
                &http,
                &dir,
                &accounts,
                None,
                &HashMap::new(),
                NOW,
                &apis(&server)
            )
            .await
            .is_empty()
        );
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();
        check(
            &http,
            &dir,
            &accounts,
            None,
            &HashMap::new(),
            NOW,
            &apis(&server),
        )
        .await;
        // No token for the account: skipped, and no request was made.
        assert!(
            check(
                &http,
                &dir,
                &accounts,
                None,
                &HashMap::new(),
                NOW + 900_000,
                &apis(&server)
            )
            .await
            .is_empty()
        );
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn notifies_new_unread_imap_mail_once() {
        use crate::imap::testing::{acceptor, play, self_signed};
        use crate::imap::{MailServer, MailServerSettings, Security};
        use crate::vault::FixedKey;

        let dir = temp_dir("imap");
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();
        let certificate = self_signed(&["localhost"]);
        let pin = crate::imap::tls::fingerprint(&certificate.0);
        let tls = acceptor(certificate);
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let login = "
            S: * OK [CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR] hi
            C: A0001 AUTHENTICATE PLAIN AHVzZXIAcGFzcw==
            S: A0001 OK in
            C: A0002 CAPABILITY
            S: * CAPABILITY IMAP4rev1
            S: A0002 OK done
        ";
        let first = format!(
            "{login}
            C: A0003 EXAMINE \"INBOX\"
            S: * 5 EXISTS
            S: * OK [UIDVALIDITY 3] ok
            S: * OK [UIDNEXT 11] next
            S: A0003 OK done
            C: A0004 LOGOUT
            S: * BYE bye
            S: A0004 OK done
            "
        );
        let second = format!(
            "{login}
            C: A0003 EXAMINE \"INBOX\"
            S: * 7 EXISTS
            S: * OK [UIDVALIDITY 3] ok
            S: * OK [UIDNEXT 13] next
            S: A0003 OK done
            C: A0004 UID SEARCH UNSEEN UID 11:*
            S: * SEARCH 12
            S: A0004 OK done
            C: A0005 UID FETCH 12 (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])
            S: * 7 FETCH (UID 12 INTERNALDATE \"14-Oct-2026 17:50:00 +0000\" BODY[HEADER.FIELDS (FROM SUBJECT)] {{50}}
            S: From: Anna <anna@example.org>
            S: Subject: Lunch?
            S:
            S: )
            S: A0005 OK done
            C: A0006 LOGOUT
            S: * BYE bye
            S: A0006 OK done
            "
        );
        let server = tokio::spawn(async move {
            for script in [first, second] {
                let (tcp, _) = listener.accept().await.map_err(|e| e.to_string())?;
                let mut stream = tls.accept(tcp).await.map_err(|e| e.to_string())?;
                play(&mut stream, &script).await?;
            }
            Ok::<(), String>(())
        });

        let vault = Vault::open(dir.join("imap.vault"), &FixedKey(vec![7; 32]));
        let server_settings = MailServer {
            host: "127.0.0.1".into(),
            port,
            security: Security::Tls,
        };
        vault.put(
            "imap:max@example.org",
            ImapAccount {
                address: "max@example.org".into(),
                name: "Max".into(),
                settings: MailServerSettings {
                    imap: server_settings.clone(),
                    smtp: server_settings,
                    username: "user".into(),
                },
                auth: ImapAuth::Password {
                    password: "pass".into(),
                },
                pinned: Some(pin),
                max_bytes: None,
                sieve: None,
            },
        );
        let http = http();
        let none = HashMap::new();
        let apis = Apis::default();
        let accounts = Accounts::new();
        // The first time only notes where the Inbox is.
        assert!(
            check(&http, &dir, &accounts, Some(&vault), &none, NOW, &apis)
                .await
                .is_empty()
        );
        let notices = check(
            &http,
            &dir,
            &accounts,
            Some(&vault),
            &none,
            NOW + 900_000,
            &apis,
        )
        .await;
        server.await.unwrap().unwrap();
        assert_eq!(
            notices,
            vec![Notice {
                tag: "imap:max@example.org/l:f:INBOX:3:12".into(),
                title: "Anna".into(),
                body: "Lunch?".into(),
                url: "action0://open?account=imap%3Amax%40example%2Eorg&message=l%3Af%3AINBOX%3A3%3A12"
                    .into(),
            }]
        );
        let state = load(&dir);
        assert_eq!(
            state.accounts["imap:max@example.org"].inbox,
            Some(InboxMark {
                validity: 3,
                last: 12
            })
        );
    }

    #[test]
    fn formats_and_reads_utc_times() {
        assert_eq!(iso_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_utc(1_792_000_000_000), "2026-10-14T17:46:40Z");
        assert_eq!(
            parse_iso_utc("2026-10-14T17:46:40Z"),
            Some(1_792_000_000_000)
        );
        assert_eq!(
            parse_iso_utc("2026-10-14T17:46:40.123Z"),
            Some(1_792_000_000_000)
        );
        assert_eq!(
            parse_iso_utc("2024-02-29T12:00:00Z")
                .map(iso_utc)
                .as_deref(),
            Some("2024-02-29T12:00:00Z")
        );
        assert_eq!(parse_iso_utc("soon"), None);
    }

    #[test]
    fn names_senders() {
        assert_eq!(
            from_header("\"Anna Berger\" <anna@example.org>"),
            "Anna Berger"
        );
        assert_eq!(from_header("<anna@example.org>"), "anna@example.org");
        assert_eq!(from_header("bob@example.org"), "bob@example.org");
    }

    const MINUTE: u64 = 60 * 1000;

    fn gmail_account() -> (Accounts, HashMap<String, String>) {
        let key = "gmail:me@example.com".to_string();
        (
            [(key.clone(), account(Provider::Google, "me@example.com"))].into(),
            [(key, "t".to_string())].into(),
        )
    }

    /// Gmail without drafts or labels, or not answering.
    async fn empty_gmail(server: &MockServer, works: bool) {
        server.reset().await;
        let answer = if works {
            ResponseTemplate::new(200).set_body_json(serde_json::json!({}))
        } else {
            ResponseTemplate::new(503)
        };
        for at in ["/gmail/drafts", "/gmail/labels"] {
            Mock::given(method("GET"))
                .and(path(at))
                .respond_with(answer.clone())
                .mount(server)
                .await;
        }
    }

    #[test]
    fn tries_again_ever_more_rarely() {
        let at = NOW;
        assert_eq!(next_send_of(&[], NOW), None);
        assert_eq!(next_send_of(&[at], at - 1), Some(at));
        let next = |now: u64| next_send_of(&[at], now).unwrap() - now;
        assert_eq!(next(at), 2 * MINUTE);
        assert_eq!(next(at + 4 * MINUTE), 2 * MINUTE);
        assert_eq!(next(at + 60 * MINUTE), 30 * MINUTE);
        // A retry never delays mail that's due before it.
        let soon = at + 65 * MINUTE;
        assert_eq!(
            next_send_of(&[at, soon], at + 60 * MINUTE),
            Some(at + 65 * MINUTE)
        );
    }

    #[tokio::test]
    async fn keeps_a_due_time_until_every_account_was_looked_through() {
        let dir = temp_dir("retry");
        configure(&dir, false, texts(), "phone".into(), Vec::new()).unwrap();
        let server = MockServer::start().await;
        let http = http();
        let (accounts, tokens) = gmail_account();
        let due = NOW + 60 * MINUTE;
        set_sends(&dir, vec![due], NOW).unwrap();

        let run = async |tokens: &HashMap<String, String>, now: u64| {
            check(&http, &dir, &accounts, None, tokens, now, &apis(&server)).await;
            next_send(&dir, now)
        };
        empty_gmail(&server, false).await;
        let later = due + 10 * MINUTE;
        assert_eq!(run(&tokens, later).await, Some(later + 5 * MINUTE));
        // No access to the account at all: the same.
        empty_gmail(&server, true).await;
        assert!(run(&HashMap::new(), later).await.is_some());
        assert_eq!(run(&tokens, later).await, None);

        // After a day it's left to the app.
        set_sends(&dir, vec![due], NOW).unwrap();
        empty_gmail(&server, false).await;
        assert!(run(&tokens, due + GIVE_UP_MS - 1).await.is_some());
        assert_eq!(run(&tokens, due + GIVE_UP_MS).await, None);
    }

    #[tokio::test]
    async fn keeps_what_the_app_changed_while_it_ran() {
        let dir = temp_dir("meanwhile");
        configure(&dir, true, texts(), "phone".into(), Vec::new()).unwrap();
        let server = MockServer::start().await;
        let http = http();
        let (accounts, tokens) = gmail_account();
        set_sends(&dir, vec![NOW], NOW).unwrap();
        let later = NOW + 10 * MINUTE;
        // The app is opened while the job asks for the drafts.
        let app = dir.clone();
        Mock::given(method("GET"))
            .and(path("/gmail/drafts"))
            .respond_with(move |_: &wiremock::Request| {
                synced(&app, "gmail:me@example.com", vec!["seen".into()], later).unwrap();
                configure(&app, false, texts(), "phone".into(), Vec::new()).unwrap();
                set_sends(&app, vec![NOW, later + MINUTE], later).unwrap();
                ResponseTemplate::new(200).set_body_json(serde_json::json!({}))
            })
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/labels"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
            .mount(&server)
            .await;
        check(&http, &dir, &accounts, None, &tokens, later, &apis(&server)).await;
        let state = load(&dir);
        assert!(!state.enabled);
        assert_eq!(state.sends, vec![later + MINUTE]);
        assert_eq!(state.accounts["gmail:me@example.com"].checked, later);
        assert_eq!(
            state.accounts["gmail:me@example.com"].notified,
            vec!["seen"]
        );
    }

    #[tokio::test]
    async fn two_jobs_at_once_send_a_mail_once() {
        let dir = temp_dir("twice");
        configure(&dir, false, texts(), "phone".into(), Vec::new()).unwrap();
        let server = MockServer::start().await;
        let http = http();
        let (accounts, tokens) = gmail_account();
        set_sends(&dir, vec![NOW], NOW).unwrap();
        // The draft is there until it's sent.
        Mock::given(method("GET"))
            .and(path("/gmail/drafts"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({
                        "drafts": [{ "id": "d1", "message": { "id": "m1" } }],
                    }))
                    .set_delay(std::time::Duration::from_millis(50)),
            )
            .up_to_n_times(1)
            .mount(&server)
            .await;
        for at in ["/gmail/drafts", "/gmail/labels"] {
            Mock::given(method("GET"))
                .and(path(at))
                .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
                .mount(&server)
                .await;
        }
        Mock::given(method("GET"))
            .and(path("/gmail/messages/m1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "raw": "U3ViamVjdDogUmVwb3J0DQoNCkhp",
                "payload": { "headers": [{
                    "name": "X-Action0-Send-At",
                    "value": format!("{}; by=phone", iso_utc(NOW)),
                }] },
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gmail/drafts/send"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(serde_json::json!({}))
                    .set_delay(std::time::Duration::from_millis(50)),
            )
            .expect(1)
            .mount(&server)
            .await;
        let apis = apis(&server);
        let one = check(&http, &dir, &accounts, None, &tokens, NOW, &apis);
        let two = check(&http, &dir, &accounts, None, &tokens, NOW, &apis);
        let (one, two) = tokio::join!(one, two);
        assert_eq!(one.len() + two.len(), 1);
        // The second only looked once the first was done.
        let order: Vec<String> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| request.url.path().replace("/gmail/", ""))
            .collect();
        assert_eq!(
            order.iter().rposition(|at| at == "drafts"),
            Some(order.len() - 2),
            "{order:?}"
        );
    }
}
