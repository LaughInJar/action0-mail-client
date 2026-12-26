//! What the Android home screen widgets show (Inbox and Agenda). One file,
//! `widgets.vault`, encrypted with the vault's key: the app writes what it
//! shows while it's open ([`put`]), the background job loads the same from
//! the servers otherwise ([`refresh`]), and the widgets (Kotlin) only read
//! it. Mail and events are in it only while a widget exists for them
//! ([`Present`]); the accounts, their colours and the ticked calendars
//! always are, so a new widget can be filled without opening the app.
//!
//! Events of calendars whose repeats only the app works out (CalDAV, iCal)
//! stay as the app last had them.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::background::{
    Apis, from_header, get_json, imap_secret, microsoft_token, send_json, sender,
};
use crate::imap::{self, ImapAccount, Login, Secret};
use crate::oauth::providers::Provider;
use crate::scheduled::{iso_utc, parse_iso_utc};
use crate::vault::{self, Accounts, Vault};

const FILE: &str = "widgets.vault";
/// Messages kept per account, and unread ones on top of them (only for a
/// widget that shows nothing else).
const MAX_ROWS: usize = 25;
/// Events kept per calendar.
const MAX_EVENTS: usize = 300;
/// How far ahead events are loaded, and how far back (events under way).
const AHEAD_MS: u64 = 31 * 24 * 60 * 60 * 1000;
const BACK_MS: u64 = 24 * 60 * 60 * 1000;
/// Messages asked for at the same time (Gmail).
const AT_ONCE: usize = 5;

/// Held while the file is read, changed and written.
static FILE_LOCK: Mutex<()> = Mutex::new(());
/// One refresh at a time: the regular job and a tap on Refresh may meet.
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Everything the widgets need.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feed {
    pub look: Look,
    /// The accounts, in the app's order.
    pub mail: Vec<MailBox>,
    /// The ticked calendars.
    pub calendars: Vec<CalendarBox>,
}

/// The app's language and theme.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Look {
    /// "en" or "de".
    pub language: String,
    /// "system", "light" or "dark".
    pub theme: String,
}

/// An account's Inbox.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailBox {
    /// The account's id.
    pub key: String,
    pub email: String,
    /// "#rrggbb".
    pub color: String,
    /// A split Inbox (Outlook's Focused Inbox): only Focused counts.
    #[serde(default)]
    pub focused: bool,
    #[serde(default)]
    pub unread: u32,
    /// The newest messages (and maybe older unread ones), newest first
    /// (`None`: not loaded).
    #[serde(default)]
    pub rows: Option<Vec<Row>>,
    /// The account needs reconnecting.
    #[serde(default)]
    pub sign_in: bool,
    /// When this was loaded (epoch ms).
    #[serde(default)]
    pub updated: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Row {
    pub id: String,
    /// The sender's name, else address.
    pub from: String,
    pub subject: String,
    pub snippet: String,
    /// Epoch ms.
    pub received: u64,
    pub unread: bool,
}

/// Who loads a calendar's events.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Loader {
    Google,
    Microsoft,
    /// Only the app (CalDAV, iCal, the demo).
    #[default]
    App,
}

/// A ticked calendar.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarBox {
    /// The calendar's source as the app names it (an account's id, …).
    pub source: String,
    /// The source's name (an account's address, …).
    pub label: String,
    pub id: String,
    /// "#rrggbb".
    pub color: String,
    pub loader: Loader,
    /// The next days' events by start (`None`: not loaded).
    #[serde(default)]
    pub events: Option<Vec<Event>>,
    /// The source needs reconnecting.
    #[serde(default)]
    pub sign_in: bool,
    #[serde(default)]
    pub updated: u64,
}

/// An event; cancelled and declined ones are left out.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// Its id, as the app knows it.
    pub id: String,
    pub title: String,
    pub start: When,
    pub end: When,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub place: String,
    /// "#rrggbb", if it isn't its calendar's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// An instant (epoch ms), or a day of an all-day event ("2026-12-24"; an
/// end is exclusive).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum When {
    At(u64),
    Day(String),
}

impl Default for When {
    fn default() -> Self {
        Self::At(0)
    }
}

/// A calendar source whose calendars the app can't name right now (they're
/// loading, or it needs reconnecting): those known from before stay.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub source: String,
    pub sign_in: bool,
}

/// Which widgets are on the home screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Present {
    pub mail: bool,
    pub agenda: bool,
    /// An Inbox widget shows only unread mail: the newest unread messages
    /// are kept too, however old they are.
    pub unread: bool,
}

/// The kept feed, if there is one that `key` opens.
pub fn load(dir: &Path, key: &[u8]) -> Option<Feed> {
    vault::read(&dir.join(FILE), key)
}

/// Changes the kept feed; an unchanged one isn't written. Whether it changed.
fn update(dir: &Path, key: &[u8], change: impl FnOnce(&mut Feed)) -> Result<bool, String> {
    let _one = FILE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let before = load(dir, key);
    let mut feed = before.clone().unwrap_or_default();
    change(&mut feed);
    if before.as_ref() == Some(&feed) {
        return Ok(false);
    }
    vault::write(&dir.join(FILE), key, &feed)
        .map(|()| true)
        .map_err(|e| e.to_string())
}

/// Takes what the app shows. Mail and events it doesn't have loaded stay as
/// kept; those of accounts and calendars it no longer names go (calendars
/// of sources in `waiting` stay). Whether anything changed.
pub fn put(
    dir: &Path,
    key: &[u8],
    mut feed: Feed,
    waiting: &[Waiting],
    present: Present,
    now: u64,
) -> Result<bool, String> {
    update(dir, key, |kept| {
        for mailbox in &mut feed.mail {
            let known = kept.mail.iter().find(|known| known.key == mailbox.key);
            match (&mut mailbox.rows, known) {
                (Some(rows), known) => {
                    if let Some(known) = known.filter(|_| present.unread) {
                        add_older_unread(rows, mailbox.unread, known);
                    }
                    tidy(rows, present);
                    // Not newer if it's the same: nothing to write then.
                    mailbox.updated = match known {
                        Some(known)
                            if known.rows.as_ref() == Some(rows)
                                && known.unread == mailbox.unread =>
                        {
                            known.updated
                        }
                        _ => now,
                    };
                }
                // The two sides of a split Inbox are different lists.
                (None, Some(known)) if known.focused == mailbox.focused => {
                    mailbox.rows.clone_from(&known.rows);
                    mailbox.unread = known.unread;
                    mailbox.updated = known.updated;
                }
                (None, _) => {}
            }
        }
        for calendar in &mut feed.calendars {
            let known = kept
                .calendars
                .iter()
                .find(|known| known.source == calendar.source && known.id == calendar.id);
            match (&mut calendar.events, known) {
                (Some(events), known) => {
                    events.truncate(MAX_EVENTS);
                    calendar.updated = match known {
                        Some(known) if known.events.as_ref() == Some(events) => known.updated,
                        _ => now,
                    };
                }
                (None, Some(known)) => {
                    calendar.events.clone_from(&known.events);
                    calendar.updated = known.updated;
                }
                (None, None) => {}
            }
        }
        for known in &kept.calendars {
            if let Some(source) = waiting.iter().find(|w| w.source == known.source) {
                feed.calendars.push(CalendarBox {
                    sign_in: known.sign_in || source.sign_in,
                    ..known.clone()
                });
            }
        }
        *kept = feed;
        strip(kept, present);
    })
}

/// The app only has the newest messages at hand: unread ones known from
/// before that are older stay, as far as the count says there are any.
fn add_older_unread(rows: &mut Vec<Row>, unread: u32, known: &MailBox) {
    let Some(oldest) = rows.iter().map(|row| row.received).min() else {
        return;
    };
    let missing = (unread as usize).saturating_sub(rows.iter().filter(|row| row.unread).count());
    let older: Vec<Row> = known
        .rows
        .iter()
        .flatten()
        .filter(|row| row.unread && row.received < oldest)
        .take(missing)
        .cloned()
        .collect();
    rows.extend(older);
}

/// Newest first, and only what a widget shows: the newest [`MAX_ROWS`],
/// and with a widget for unread mail as many unread ones.
fn tidy(rows: &mut Vec<Row>, present: Present) {
    rows.sort_by_key(|row| std::cmp::Reverse(row.received));
    let (mut all, mut unread) = (0, 0);
    rows.retain(|row| {
        all += 1;
        unread += usize::from(row.unread);
        all <= MAX_ROWS || (present.unread && row.unread && unread <= MAX_ROWS)
    });
}

/// Forgets mail and events no widget shows (any more).
pub fn keep_only(dir: &Path, key: &[u8], present: Present) -> Result<(), String> {
    if load(dir, key).is_none() {
        return Ok(());
    }
    update(dir, key, |feed| strip(feed, present)).map(|_| ())
}

fn strip(feed: &mut Feed, present: Present) {
    if !present.mail {
        for mailbox in &mut feed.mail {
            mailbox.rows = None;
            mailbox.unread = 0;
            mailbox.updated = 0;
        }
    }
    for rows in feed.mail.iter_mut().flat_map(|mailbox| &mut mailbox.rows) {
        tidy(rows, present);
    }
    if !present.agenda {
        for calendar in &mut feed.calendars {
            calendar.events = None;
            calendar.updated = 0;
        }
    }
}

/// The Google accounts' access tokens, from Play services.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleTokens {
    /// By account id.
    #[serde(default)]
    pub tokens: HashMap<String, String>,
    /// Accounts whose access has to be confirmed again.
    #[serde(default)]
    pub sign_in: HashSet<String>,
}

/// How loading something went.
enum Loaded<T> {
    Yes(T),
    /// The account needs reconnecting.
    SignIn,
    /// Not this time (offline, the server is busy): what's kept stays.
    No,
}

impl<T> From<Result<T, String>> for Loaded<T> {
    fn from(result: Result<T, String>) -> Self {
        match result {
            Ok(value) => Self::Yes(value),
            Err(error) if error == "HTTP 401" => Self::SignIn,
            Err(_) => Self::No,
        }
    }
}

/// Loads the mail and events the widgets on the home screen show. Every
/// account is written as soon as it's there, unless the app has handed over
/// something newer meanwhile; one that can't be loaded stays as it is.
/// `accounts` and `imap`: the vaults, `google`: tokens from Play services.
#[allow(clippy::too_many_arguments)]
pub async fn refresh(
    http: &reqwest::Client,
    dir: &Path,
    key: &[u8],
    accounts: &Accounts,
    imap: Option<&Vault<ImapAccount>>,
    google: &GoogleTokens,
    present: Present,
    now: u64,
    apis: &Apis,
) {
    let _one = RUNNING.lock().await;
    let Some(feed) = load(dir, key) else { return };
    let imap_accounts = imap.map(Vault::all).unwrap_or_default();
    // Each account's token, or that it needs the user (once per refresh).
    let mut tokens: BTreeMap<&str, Loaded<String>> = BTreeMap::new();
    let wanted = feed
        .mail
        .iter()
        .filter(|_| present.mail)
        .map(|mailbox| &mailbox.key)
        .chain(
            feed.calendars
                .iter()
                .filter(|calendar| present.agenda && calendar.loader != Loader::App)
                .map(|calendar| &calendar.source),
        );
    for source in wanted {
        let Some(account) = accounts.get(source) else {
            continue;
        };
        if tokens.contains_key(source.as_str()) {
            continue;
        }
        let token = match account.provider {
            Provider::Google => match google.tokens.get(source) {
                Some(token) => Loaded::Yes(token.clone()),
                None if google.sign_in.contains(source) => Loaded::SignIn,
                None => Loaded::No,
            },
            Provider::Microsoft => match microsoft_token(http, apis, account).await {
                Ok(token) => Loaded::Yes(token),
                // "invalid_grant": the refresh token no longer counts.
                Err(error) if error == "HTTP 400" || error == "HTTP 401" => Loaded::SignIn,
                Err(_) => Loaded::No,
            },
        };
        tokens.insert(source, token);
    }

    for mailbox in feed.mail.iter().filter(|_| present.mail) {
        // Another refresh, or the app, was faster.
        if mailbox.updated > now {
            continue;
        }
        let known = mailbox.rows.as_deref().unwrap_or_default();
        let loaded = if let Some(account) = accounts.get(&mailbox.key) {
            match (tokens.get(mailbox.key.as_str()), account.provider) {
                (Some(Loaded::Yes(token)), Provider::Google) => {
                    gmail_inbox(http, apis, token, known, present).await.into()
                }
                (Some(Loaded::Yes(token)), Provider::Microsoft) => {
                    graph_inbox(http, apis, token, mailbox.focused, present)
                        .await
                        .into()
                }
                (Some(Loaded::SignIn), _) => Loaded::SignIn,
                _ => Loaded::No,
            }
        } else if let Some(account) = imap_accounts.get(&mailbox.key) {
            match imap_inbox(http, imap, &mailbox.key, account, present).await {
                Ok(found) => Loaded::Yes(found),
                Err(error) if error.kind == imap::ErrorKind::Auth => Loaded::SignIn,
                Err(_) => Loaded::No,
            }
        } else {
            Loaded::No
        };
        let _ = update(dir, key, |feed| {
            let kept = feed.mail.iter_mut().find(|kept| {
                kept.key == mailbox.key
                    && kept.focused == mailbox.focused
                    && kept.updated == mailbox.updated
            });
            let Some(kept) = kept else { return };
            match loaded {
                Loaded::Yes((mut rows, unread)) => {
                    tidy(&mut rows, present);
                    kept.rows = Some(rows);
                    kept.unread = unread;
                    kept.sign_in = false;
                    kept.updated = now;
                }
                Loaded::SignIn => kept.sign_in = true,
                Loaded::No => {}
            }
        });
    }

    // The colours of Outlook's categories, once per account.
    let mut categories: HashMap<&str, HashMap<String, String>> = HashMap::new();
    for calendar in feed.calendars.iter().filter(|_| present.agenda) {
        if calendar.updated > now {
            continue;
        }
        let loaded = match (tokens.get(calendar.source.as_str()), calendar.loader) {
            (_, Loader::App) => continue,
            (Some(Loaded::Yes(token)), Loader::Google) => {
                google_events(http, apis, token, &calendar.id, now)
                    .await
                    .into()
            }
            (Some(Loaded::Yes(token)), Loader::Microsoft) => {
                let source = calendar.source.as_str();
                if !categories.contains_key(source) {
                    // Without them the events show in their calendar's colour.
                    let loaded = graph_categories(http, apis, token).await;
                    categories.insert(source, loaded.unwrap_or_default());
                }
                graph_events(http, apis, token, &calendar.id, &categories[source], now)
                    .await
                    .into()
            }
            (Some(Loaded::SignIn), _) => Loaded::SignIn,
            _ => Loaded::No,
        };
        let _ = update(dir, key, |feed| {
            let kept = feed.calendars.iter_mut().find(|kept| {
                kept.source == calendar.source
                    && kept.id == calendar.id
                    && kept.updated == calendar.updated
            });
            let Some(kept) = kept else { return };
            match loaded {
                Loaded::Yes(events) => {
                    kept.events = Some(events);
                    kept.sign_in = false;
                    kept.updated = now;
                }
                Loaded::SignIn => kept.sign_in = true,
                Loaded::No => {}
            }
        });
    }
}

/// Gmail's Inbox: messages that are `known` already are only asked whether
/// they're unread (nothing else of them changes).
async fn gmail_inbox(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    known: &[Row],
    present: Present,
) -> Result<(Vec<Row>, u32), String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Label {
        #[serde(default)]
        messages_unread: u32,
    }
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
        #[serde(default)]
        internal_date: String,
        #[serde(default)]
        snippet: String,
        #[serde(default)]
        payload: Payload,
    }
    #[derive(Default, Deserialize)]
    struct Payload {
        #[serde(default)]
        headers: Vec<Header>,
    }
    #[derive(Deserialize)]
    struct Header {
        name: String,
        value: String,
    }

    let inbox = format!(
        "{}messages?maxResults={MAX_ROWS}&labelIds=INBOX",
        apis.gmail
    );
    let list: List = get_json(http, &inbox, token).await?;
    // The newest unread ones: whatever of the list is unread is among them.
    let unread: List = get_json(http, &format!("{inbox}&labelIds=UNREAD"), token).await?;
    let label: Label = get_json(http, &format!("{}labels/INBOX", apis.gmail), token).await?;
    let mut ids: Vec<String> = list.messages.into_iter().map(|Id { id }| id).collect();
    let unread: Vec<String> = unread.messages.into_iter().map(|Id { id }| id).collect();
    if present.unread {
        let older: Vec<String> = unread
            .iter()
            .filter(|id| !ids.contains(id))
            .cloned()
            .collect();
        ids.extend(older);
    }
    let mut rows = Vec::with_capacity(ids.len());
    for some in ids.chunks(AT_ONCE) {
        let loading = some.iter().map(|id| async move {
            if let Some(row) = known.iter().find(|row| row.id == *id) {
                return Ok(row.clone());
            }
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
                    .map(|header| header.value.as_str())
                    .unwrap_or_default()
            };
            Ok::<_, String>(Row {
                id: id.clone(),
                from: from_header(header("From")),
                subject: header("Subject").to_string(),
                snippet: decode_entities(&message.snippet),
                received: message.internal_date.parse().unwrap_or_default(),
                unread: false,
            })
        });
        for row in futures::future::join_all(loading).await {
            match row {
                Ok(row) => rows.push(row),
                // Deleted since it was listed.
                Err(error) if error == "HTTP 404" => {}
                Err(error) => return Err(error),
            }
        }
    }
    for row in &mut rows {
        row.unread = unread.contains(&row.id);
    }
    Ok((rows, label.messages_unread))
}

/// Outlook's Inbox (`focused`: of a split one only Focused).
async fn graph_inbox(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    focused: bool,
    present: Present,
) -> Result<(Vec<Row>, u32), String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        value: Vec<Message>,
        #[serde(default, rename = "@odata.count")]
        count: u32,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Message {
        id: String,
        #[serde(default)]
        subject: Option<String>,
        #[serde(default)]
        from: Option<From>,
        #[serde(default)]
        body_preview: Option<String>,
        #[serde(default)]
        received_date_time: String,
        #[serde(default)]
        is_read: bool,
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
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Folder {
        #[serde(default)]
        unread_item_count: u32,
    }

    const FOCUSED: &str = "inferenceClassification eq 'focused'";
    let messages = format!("{}mailFolders/inbox/messages", apis.graph);
    // The newest messages matching `filters`.
    let newest = async |filters: &[&str]| -> Result<Vec<Message>, String> {
        let mut url = url::Url::parse(&messages).map_err(|e| e.to_string())?;
        if !filters.is_empty() {
            // Graph wants the $orderby property first in $filter.
            url.query_pairs_mut().append_pair(
                "$filter",
                &format!(
                    "receivedDateTime ge 1900-01-01T00:00:00Z and {}",
                    filters.join(" and ")
                ),
            );
        }
        url.query_pairs_mut()
            .append_pair("$orderby", "receivedDateTime desc")
            .append_pair("$top", &MAX_ROWS.to_string())
            .append_pair(
                "$select",
                "id,subject,from,receivedDateTime,isRead,bodyPreview",
            );
        // The ids the app uses (they stay when a message moves).
        let request = http
            .get(url)
            .bearer_auth(token)
            .header("Prefer", "IdType=\"ImmutableId\"");
        Ok(send_json::<List>(request).await?.value)
    };
    let mut found = newest(if focused { &[FOCUSED] } else { &[] }).await?;
    if present.unread {
        let unread: &[&str] = if focused {
            &["isRead eq false", FOCUSED]
        } else {
            &["isRead eq false"]
        };
        for message in newest(unread).await? {
            if !found.iter().any(|known| known.id == message.id) {
                found.push(message);
            }
        }
    }

    let unread = if focused {
        let mut url = url::Url::parse(&messages).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("$filter", &format!("isRead eq false and {FOCUSED}"))
            .append_pair("$count", "true")
            .append_pair("$top", "1")
            .append_pair("$select", "id");
        let request = http
            .get(url)
            .bearer_auth(token)
            .header("ConsistencyLevel", "eventual");
        send_json::<List>(request).await?.count
    } else {
        let url = format!("{}mailFolders/inbox?$select=unreadItemCount", apis.graph);
        get_json::<Folder>(http, &url, token)
            .await?
            .unread_item_count
    };
    let rows = found
        .into_iter()
        .map(|message| {
            let (name, address) = message
                .from
                .map(|from| (from.email_address.name, from.email_address.address))
                .unwrap_or_default();
            Row {
                id: message.id,
                from: sender(name.as_deref(), address.as_deref().unwrap_or_default()),
                subject: message.subject.unwrap_or_default(),
                snippet: one_line(&message.body_preview.unwrap_or_default()),
                received: parse_iso_utc(&message.received_date_time).unwrap_or_default(),
                unread: !message.is_read,
            }
        })
        .collect();
    Ok((rows, unread))
}

/// A mail server account's Inbox.
async fn imap_inbox(
    http: &reqwest::Client,
    vault: Option<&Vault<ImapAccount>>,
    key: &str,
    account: &ImapAccount,
    present: Present,
) -> Result<(Vec<Row>, u32), imap::MailServerError> {
    let (secret, bearer) = imap_secret(http, vault, key, account).await?;
    let login = Login {
        server: &account.settings.imap,
        username: &account.settings.username,
        secret: if bearer {
            Secret::Bearer(&secret)
        } else {
            Secret::Password(&secret)
        },
    };
    let tls = imap::tls::Connector::new(account.pinned.as_deref())?;
    let mut session = imap::session::connect(&login, &tls).await?;
    let found = imap::newest_inbox(&mut session, MAX_ROWS, present.unread).await;
    session.logout().await;
    let (rows, unread) = found?;
    let rows = rows
        .into_iter()
        .map(|message| Row {
            id: message.id,
            from: message.from,
            subject: message.subject,
            snippet: message.snippet,
            received: u64::try_from(message.received).unwrap_or_default(),
            unread: message.unread,
        })
        .collect();
    Ok((rows, u32::try_from(unread).unwrap_or(u32::MAX)))
}

/// The time span events are loaded for, as ISO instants.
fn span(now: u64) -> (String, String) {
    (
        iso_utc(now.saturating_sub(BACK_MS)),
        iso_utc(now + AHEAD_MS),
    )
}

fn escaped(value: &str) -> String {
    percent_encoding::utf8_percent_encode(value, COMPONENT).to_string()
}

/// What `encodeURIComponent` leaves alone: the app makes Google's event ids
/// with it (`eventIdOf` in `src/providers/gmail/calendar.ts`).
const COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

/// Google's event colours by `colorId`, as the app shows them
/// (`GOOGLE_COLORS` in `src/core/eventColors.ts`).
fn google_color(id: &str) -> Option<&'static str> {
    Some(match id {
        "1" => "#7986cb",
        "2" => "#33b679",
        "3" => "#8e24aa",
        "4" => "#e67c73",
        "5" => "#f6bf26",
        "6" => "#f4511e",
        "7" => "#039be5",
        "8" => "#616161",
        "9" => "#3f51b5",
        "10" => "#0b8043",
        "11" => "#d50000",
        _ => return None,
    })
}

/// Outlook's category colours (`preset0` … `preset24`), as the app shows
/// them (`OUTLOOK_CATEGORY_COLORS` in `src/providers/microsoft/folders.ts`).
const CATEGORY_COLORS: [&str; 25] = [
    "#e74856", "#ff8c00", "#ab620d", "#fff100", "#47d041", "#30c6cc", "#73aa24", "#4cb4e7",
    "#8764b8", "#f495bf", "#a0aebe", "#5a7384", "#b1adab", "#5d5a58", "#000000", "#750b1c",
    "#ca5010", "#8e562e", "#986f0b", "#0b6a0b", "#038387", "#5c7e01", "#004e8c", "#5c2e91",
    "#9b0062",
];

/// A Google calendar's events (repeating ones as their occurrences).
async fn google_events(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    calendar: &str,
    now: u64,
) -> Result<Vec<Event>, String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        items: Vec<Item>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Item {
        id: String,
        #[serde(default)]
        status: String,
        #[serde(default)]
        summary: String,
        #[serde(default)]
        location: String,
        start: Option<Time>,
        end: Option<Time>,
        #[serde(default)]
        color_id: String,
        #[serde(default)]
        attendees: Vec<Attendee>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Time {
        date: Option<String>,
        date_time: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Attendee {
        #[serde(default, rename = "self")]
        me: bool,
        #[serde(default)]
        response_status: String,
    }
    // Asked for in UTC, so the times end in "Z".
    fn when(time: Option<Time>) -> Option<When> {
        let time = time?;
        match (time.date, time.date_time) {
            (Some(day), _) => Some(When::Day(day)),
            (None, Some(at)) => parse_iso_utc(&at).map(When::At),
            _ => None,
        }
    }

    let (from, to) = span(now);
    let mut url = url::Url::parse(&format!(
        "{}calendars/{}/events",
        apis.google_calendar,
        escaped(calendar)
    ))
    .map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("timeMin", &from)
        .append_pair("timeMax", &to)
        .append_pair("timeZone", "UTC")
        .append_pair("singleEvents", "true")
        .append_pair("orderBy", "startTime")
        .append_pair("maxResults", &MAX_EVENTS.to_string())
        .append_pair(
            "fields",
            "items(id,status,summary,location,start,end,colorId,attendees(self,responseStatus))",
        );
    let list: List = get_json(http, url.as_str(), token).await?;
    Ok(list
        .items
        .into_iter()
        .filter(|item| {
            item.status != "cancelled"
                && !item
                    .attendees
                    .iter()
                    .any(|attendee| attendee.me && attendee.response_status == "declined")
        })
        .filter_map(|item| {
            Some(Event {
                id: format!("{}/{}", escaped(calendar), item.id),
                title: item.summary,
                start: when(item.start)?,
                end: when(item.end)?,
                place: item.location,
                color: google_color(&item.color_id).map(Into::into),
            })
        })
        .collect())
}

/// The colours of an account's Outlook categories by name (without those
/// that have none).
async fn graph_categories(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
) -> Result<HashMap<String, String>, String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        value: Vec<Category>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Category {
        display_name: String,
        #[serde(default)]
        color: Option<String>,
    }
    let url = format!("{}outlook/masterCategories", apis.graph);
    let list: List = get_json(http, &url, token).await?;
    Ok(list
        .value
        .into_iter()
        .filter_map(
            |Category {
                 display_name,
                 color,
             }| {
                let preset: usize = color?.strip_prefix("preset")?.parse().ok()?;
                let color = CATEGORY_COLORS.get(preset)?;
                Some((display_name, (*color).to_string()))
            },
        )
        .collect())
}

/// An Outlook calendar's events (repeating ones as their occurrences), in
/// the colour of their first category that has one.
async fn graph_events(
    http: &reqwest::Client,
    apis: &Apis,
    token: &str,
    calendar: &str,
    categories: &HashMap<String, String>,
    now: u64,
) -> Result<Vec<Event>, String> {
    #[derive(Deserialize)]
    struct List {
        #[serde(default)]
        value: Vec<Item>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Item {
        id: String,
        #[serde(default)]
        subject: Option<String>,
        start: Time,
        end: Time,
        #[serde(default)]
        is_all_day: bool,
        #[serde(default)]
        is_cancelled: bool,
        #[serde(default)]
        location: Option<Location>,
        #[serde(default)]
        response_status: Option<Response>,
        #[serde(default)]
        categories: Vec<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Time {
        date_time: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Location {
        #[serde(default)]
        display_name: Option<String>,
    }
    #[derive(Deserialize)]
    struct Response {
        #[serde(default)]
        response: String,
    }
    // "2026-10-20T09:30:00.0000000", in UTC; of all-day events the date.
    let when = |time: &Time, all_day: bool| {
        if all_day {
            time.date_time.get(..10).map(|day| When::Day(day.into()))
        } else {
            parse_iso_utc(&time.date_time).map(When::At)
        }
    };

    let (from, to) = span(now);
    let mut url = url::Url::parse(&format!(
        "{}calendars/{}/calendarView",
        apis.graph,
        escaped(calendar)
    ))
    .map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("startDateTime", &from)
        .append_pair("endDateTime", &to)
        .append_pair("$orderby", "start/dateTime")
        .append_pair("$top", &MAX_EVENTS.to_string())
        .append_pair(
            "$select",
            "id,subject,start,end,isAllDay,isCancelled,location,responseStatus,categories",
        );
    let request = http
        .get(url)
        .bearer_auth(token)
        .header("Prefer", "outlook.timezone=\"UTC\"");
    let list: List = send_json(request).await?;
    Ok(list
        .value
        .into_iter()
        .filter(|item| {
            !item.is_cancelled
                && item
                    .response_status
                    .as_ref()
                    .is_none_or(|status| status.response != "declined")
        })
        .filter_map(|item| {
            Some(Event {
                start: when(&item.start, item.is_all_day)?,
                end: when(&item.end, item.is_all_day)?,
                id: item.id,
                title: item.subject.unwrap_or_default(),
                place: item
                    .location
                    .and_then(|location| location.display_name)
                    .unwrap_or_default(),
                color: item
                    .categories
                    .iter()
                    .find_map(|name| categories.get(name))
                    .cloned(),
            })
        })
        .collect())
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The HTML entities of Gmail's snippets (`&#39;`, `&amp;`, …), like
/// `decodeHtmlEntities` in `src/providers/gmail/mappers.ts`.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let entity = rest
            .find(';')
            .filter(|end| (2..=10).contains(end))
            .map(|end| (&rest[1..end], end));
        let decoded = entity.and_then(|(name, end)| {
            let character = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let number = name.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16),
                        None => number.parse(),
                    };
                    code.ok()
                        .filter(|code| *code > 0)
                        .and_then(char::from_u32)?
                }
            };
            Some((character, end))
        });
        match decoded {
            Some((character, end)) => {
                out.push(character);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The JNI entry points of the widgets and their job (`Native.kt`).
#[cfg(target_os = "android")]
mod jni_entry {
    use std::path::PathBuf;

    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use jni::JNIEnv;
    use jni::objects::{JClass, JString};
    use jni::sys::{jboolean, jstring};

    use super::{GoogleTokens, Present};
    use crate::background::jni_entry::{answer, imap_vault, text, vault};

    fn present(mail: jboolean, agenda: jboolean, unread: jboolean) -> Present {
        Present {
            mail: mail != 0,
            agenda: agenda != 0,
            unread: unread != 0,
        }
    }

    /// What the widgets show, as JSON ("" for nothing yet).
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_widgets<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
        key: JString<'local>,
    ) -> jstring {
        let (dir, key) = (text(&mut env, &dir), text(&mut env, &key));
        let json = std::panic::catch_unwind(|| {
            let key = STANDARD.decode(&key).ok()?;
            let feed = super::load(&PathBuf::from(&dir), &key)?;
            serde_json::to_string(&feed).ok()
        })
        .ok()
        .flatten()
        .unwrap_or_default();
        answer(&mut env, json)
    }

    /// Forgets the mail or events no widget shows any more.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_keepWidgets<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
        key: JString<'local>,
        mail: jboolean,
        agenda: jboolean,
        unread: jboolean,
    ) {
        let (dir, key) = (text(&mut env, &dir), text(&mut env, &key));
        let _ = std::panic::catch_unwind(|| {
            if let Ok(key) = STANDARD.decode(&key) {
                let _ = super::keep_only(&PathBuf::from(&dir), &key, present(mail, agenda, unread));
            }
        });
    }

    /// Loads what the widgets show from the servers. `google`: JSON
    /// `{tokens: {account: token}, signIn: [account]}`.
    #[unsafe(no_mangle)]
    pub extern "system" fn Java_app_action0_plugin_Native_refreshWidgets<'local>(
        mut env: JNIEnv<'local>,
        _class: JClass<'local>,
        dir: JString<'local>,
        key: JString<'local>,
        google: JString<'local>,
        mail: jboolean,
        agenda: jboolean,
        unread: jboolean,
    ) {
        let (dir, key) = (text(&mut env, &dir), text(&mut env, &key));
        let google = text(&mut env, &google);
        let _ = std::panic::catch_unwind(|| {
            // The job may run without the app (and so without its setup).
            let _ = rustls::crypto::ring::default_provider().install_default();
            let Ok(raw_key) = STANDARD.decode(&key) else {
                return;
            };
            let Some(accounts) = vault(&dir, &key) else {
                return;
            };
            let imap = imap_vault(&dir, &key);
            let google: GoogleTokens = serde_json::from_str(&google).unwrap_or_default();
            let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            else {
                return;
            };
            runtime.block_on(super::refresh(
                &crate::net::http_client(),
                &PathBuf::from(&dir),
                &raw_key,
                &accounts.all(),
                imap.as_ref(),
                &google,
                present(mail, agenda, unread),
                crate::oauth::now_ms(),
                &crate::background::Apis::default(),
            ));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::providers::Client;
    use crate::vault::StoredAccount;
    use serde_json::json;
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    /// 2026-12-26T12:00:00Z.
    const NOW: u64 = 1_798_286_400_000;
    const KEY: [u8; 32] = [7; 32];
    const BOTH: Present = Present {
        mail: true,
        agenda: true,
        unread: false,
    };

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("action0-widgets-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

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

    fn accounts(provider: Provider, key: &str) -> Accounts {
        [(
            key.to_string(),
            StoredAccount {
                provider,
                client: Client {
                    id: "client".into(),
                    secret: None,
                },
                refresh_token: "refresh".into(),
                scopes: vec!["scope".into()],
                email: "me@example.com".into(),
                tenant: None,
            },
        )]
        .into()
    }

    fn google(key: &str) -> GoogleTokens {
        GoogleTokens {
            tokens: [(key.to_string(), "t".to_string())].into(),
            sign_in: HashSet::new(),
        }
    }

    fn row(id: &str, received: u64) -> Row {
        Row {
            id: id.into(),
            from: "Anna".into(),
            subject: format!("Subject {id}"),
            snippet: "Hi".into(),
            received,
            unread: true,
        }
    }

    fn mailbox(key: &str, rows: Option<Vec<Row>>) -> MailBox {
        MailBox {
            key: key.into(),
            email: format!("{key}@example.com"),
            color: "#2563eb".into(),
            unread: rows
                .as_ref()
                .map_or(0, |rows| u32::try_from(rows.len()).unwrap()),
            rows,
            ..MailBox::default()
        }
    }

    fn calendar(source: &str, id: &str, loader: Loader, events: Option<Vec<Event>>) -> CalendarBox {
        CalendarBox {
            source: source.into(),
            label: source.into(),
            id: id.into(),
            color: "#039be5".into(),
            loader,
            events,
            ..CalendarBox::default()
        }
    }

    fn event(id: &str) -> Event {
        Event {
            id: id.into(),
            title: "Lunch".into(),
            start: When::At(NOW),
            end: When::At(NOW + 3_600_000),
            place: String::new(),
            color: None,
        }
    }

    #[test]
    fn is_kept_encrypted_and_only_for_widgets_that_exist() {
        let dir = temp_dir("kept");
        let feed = Feed {
            mail: vec![mailbox("a", Some(vec![row("m1", 1)]))],
            calendars: vec![calendar("a", "c", Loader::App, Some(vec![event("e1")]))],
            ..Feed::default()
        };
        // No widget yet: the accounts and calendars, but nothing of them.
        put(&dir, &KEY, feed.clone(), &[], Present::default(), NOW).unwrap();
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].email, "a@example.com");
        assert_eq!((kept.mail[0].rows.clone(), kept.mail[0].unread), (None, 0));
        assert_eq!(kept.calendars[0].events, None);

        assert!(put(&dir, &KEY, feed.clone(), &[], BOTH, NOW).unwrap());
        let bytes = std::fs::read(dir.join(FILE)).unwrap();
        assert!(!bytes.windows(7).any(|part| part == b"Subject"));
        assert!(load(&dir, &[8; 32]).is_none());
        assert_eq!(load(&dir, &KEY).unwrap().mail[0].updated, NOW);
        // The same again changes nothing.
        assert!(!put(&dir, &KEY, feed, &[], BOTH, NOW + 1000).unwrap());

        // The Inbox widget was removed: its mail goes, the events stay.
        let agenda = Present {
            mail: false,
            agenda: true,
            unread: false,
        };
        keep_only(&dir, &KEY, agenda).unwrap();
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].rows, None);
        assert_eq!(kept.calendars[0].events, Some(vec![event("e1")]));
    }

    #[test]
    fn keeps_what_the_app_has_not_loaded_and_drops_accounts_that_are_gone() {
        let dir = temp_dir("merge");
        let first = Feed {
            mail: vec![
                mailbox("a", Some(vec![row("m1", 1)])),
                mailbox("b", Some(vec![row("m2", 2)])),
            ],
            calendars: vec![calendar("a", "c", Loader::App, Some(vec![event("e1")]))],
            ..Feed::default()
        };
        put(&dir, &KEY, first, &[], BOTH, NOW).unwrap();
        let mut signed_out = mailbox("a", None);
        signed_out.sign_in = true;
        let second = Feed {
            mail: vec![signed_out],
            calendars: vec![calendar("a", "c", Loader::App, None)],
            ..Feed::default()
        };
        put(&dir, &KEY, second, &[], BOTH, NOW + 1000).unwrap();
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail.len(), 1);
        assert!(kept.mail[0].sign_in);
        assert_eq!(kept.mail[0].rows, Some(vec![row("m1", 1)]));
        assert_eq!((kept.mail[0].unread, kept.mail[0].updated), (1, NOW));
        assert_eq!(kept.calendars[0].events, Some(vec![event("e1")]));

        // Its Inbox is split now: the whole Inbox isn't Focused.
        let mut focused = mailbox("a", None);
        focused.focused = true;
        let third = Feed {
            mail: vec![focused],
            ..Feed::default()
        };
        // Its calendars can't be loaded, so the app doesn't name them.
        let waiting = [Waiting {
            source: "a".into(),
            sign_in: true,
        }];
        put(&dir, &KEY, third.clone(), &waiting, BOTH, NOW + 2000).unwrap();
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].rows, None);
        assert_eq!(kept.calendars[0].events, Some(vec![event("e1")]));
        assert!(kept.calendars[0].sign_in);

        // It has none (any more).
        put(&dir, &KEY, third, &[], BOTH, NOW + 3000).unwrap();
        assert!(load(&dir, &KEY).unwrap().calendars.is_empty());
    }

    #[test]
    fn a_widget_for_unread_mail_keeps_older_unread_messages() {
        let dir = temp_dir("unread");
        let read = |id: &str, received| Row {
            unread: false,
            ..row(id, received)
        };
        // 30 read messages, and unread ones before and after the 25th.
        let mut rows: Vec<Row> = (100..130).map(|n| read(&n.to_string(), n)).collect();
        rows.extend([row("new", 200), row("old", 50), row("older", 40)]);
        let mut inbox = mailbox("a", Some(rows));
        inbox.unread = 3;
        let feed = |inbox: MailBox| Feed {
            mail: vec![inbox],
            ..Feed::default()
        };
        let kept = || load(&dir, &KEY).unwrap().mail[0].rows.clone().unwrap();
        put(&dir, &KEY, feed(inbox.clone()), &[], BOTH, NOW).unwrap();
        assert_eq!((kept().len(), kept()[0].id.as_str()), (25, "new"));

        let only_unread = Present {
            unread: true,
            ..BOTH
        };
        put(&dir, &KEY, feed(inbox.clone()), &[], only_unread, NOW).unwrap();
        let ids: Vec<String> = kept().iter().map(|row| row.id.clone()).collect();
        assert_eq!(ids.len(), 27);
        assert_eq!(ids[25..], ["old", "older"]);

        // The app has only loaded the newest: as many older ones stay as
        // the count says there are (one was read).
        inbox.rows = Some(vec![row("new", 200), read("129", 129)]);
        inbox.unread = 2;
        put(&dir, &KEY, feed(inbox), &[], only_unread, NOW).unwrap();
        let ids: Vec<String> = kept().iter().map(|row| row.id.clone()).collect();
        assert_eq!(ids, ["new", "129", "old"]);

        // The widget was set back to all mail.
        keep_only(&dir, &KEY, BOTH).unwrap();
        assert_eq!(kept().len(), 3);
    }

    #[tokio::test]
    async fn refreshes_gmail_and_only_loads_messages_it_does_not_know() {
        let dir = temp_dir("gmail");
        let server = MockServer::start().await;
        let feed = Feed {
            mail: vec![mailbox(
                "g",
                Some(vec![row("known", NOW - 5000), row("archived", NOW - 9000)]),
            )],
            ..Feed::default()
        };
        put(&dir, &KEY, feed, &[], BOTH, NOW - 1000).unwrap();
        // More specific first: the unread ones are asked for with both labels.
        Mock::given(method("GET"))
            .and(path("/gmail/messages"))
            .and(query_param("labelIds", "UNREAD"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({ "messages": [{ "id": "new" }] })),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages"))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                json!({ "messages": [{ "id": "new" }, { "id": "known" }, { "id": "gone" }] }),
            ))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/labels/INBOX"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "messagesUnread": 7 })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages/new"))
            .and(header("authorization", "Bearer t"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "internalDate": NOW.to_string(),
                "snippet": "It&#39;s 5 &lt; 6 &amp; more &unknown;",
                "payload": { "headers": [
                    { "name": "from", "value": "\"Bob\" <bob@example.org>" },
                    { "name": "Subject", "value": "News" },
                ] },
            })))
            .expect(1)
            .mount(&server)
            .await;
        // Not mocked: "gone" answers 404, and "known" isn't asked for.

        refresh(
            &http(),
            &dir,
            &KEY,
            &accounts(Provider::Google, "g"),
            None,
            &google("g"),
            BOTH,
            NOW,
            &apis(&server),
        )
        .await;
        let kept = load(&dir, &KEY).unwrap();
        let mut known = row("known", NOW - 5000);
        known.unread = false;
        assert_eq!(
            kept.mail[0].rows,
            Some(vec![
                Row {
                    id: "new".into(),
                    from: "Bob".into(),
                    subject: "News".into(),
                    snippet: "It's 5 < 6 & more &unknown;".into(),
                    received: NOW,
                    unread: true,
                },
                known,
            ])
        );
        assert_eq!((kept.mail[0].unread, kept.mail[0].updated), (7, NOW));
        let asked = server.received_requests().await.unwrap();
        assert!(!asked.iter().any(|r| r.url.path().ends_with("/known")));
    }

    #[tokio::test]
    async fn refreshes_outlooks_focused_mail_and_calendars() {
        let dir = temp_dir("graph");
        let server = MockServer::start().await;
        let mut inbox = mailbox("m", None);
        inbox.focused = true;
        let feed = Feed {
            mail: vec![inbox],
            calendars: vec![calendar("m", "c/1=", Loader::Microsoft, None)],
            ..Feed::default()
        };
        put(&dir, &KEY, feed, &[], BOTH, NOW - 1000).unwrap();
        Mock::given(method("POST"))
            .and(path("/token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "access_token": "t", "refresh_token": "r2", "expires_in": 3600,
            })))
            // Once for mail and calendars together.
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/graph/mailFolders/inbox/messages"))
            .and(query_param("$count", "true"))
            .and(query_param(
                "$filter",
                "isRead eq false and inferenceClassification eq 'focused'",
            ))
            .and(header("ConsistencyLevel", "eventual"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "@odata.count": 3, "value": [{ "id": "x" }] })),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/graph/mailFolders/inbox/messages"))
            .and(query_param("$top", "25"))
            .and(query_param(
                "$filter",
                "receivedDateTime ge 1900-01-01T00:00:00Z and inferenceClassification eq 'focused'",
            ))
            .and(header("Prefer", "IdType=\"ImmutableId\""))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "value": [{
                "id": "i1",
                "subject": null,
                "from": { "emailAddress": { "name": "", "address": "eva@example.org" } },
                "bodyPreview": "Hello\r\n\r\nthere",
                "receivedDateTime": "2026-12-26T11:00:00Z",
                "isRead": false,
            }] })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/graph/calendars/c%2F1%3D/calendarView"))
            .and(query_param("startDateTime", "2026-12-25T12:00:00Z"))
            .and(header("Prefer", "outlook.timezone=\"UTC\""))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "value": [
                {
                    "id": "e1", "subject": "Standup",
                    "start": { "dateTime": "2026-12-28T08:00:00.0000000" },
                    "end": { "dateTime": "2026-12-28T08:15:00.0000000" },
                    "location": { "displayName": "Room 1" },
                    "responseStatus": { "response": "organizer" },
                    "categories": ["Plain", "Gone", "Team"],
                },
                {
                    "id": "e2", "subject": "Holiday", "isAllDay": true,
                    "start": { "dateTime": "2026-12-31T00:00:00.0000000" },
                    "end": { "dateTime": "2027-01-02T00:00:00.0000000" },
                },
                {
                    "id": "no", "isCancelled": true,
                    "start": { "dateTime": "2026-12-28T08:00:00.0000000" },
                    "end": { "dateTime": "2026-12-28T08:15:00.0000000" },
                },
                {
                    "id": "no", "responseStatus": { "response": "declined" },
                    "start": { "dateTime": "2026-12-28T08:00:00.0000000" },
                    "end": { "dateTime": "2026-12-28T08:15:00.0000000" },
                },
            ] })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/graph/outlook/masterCategories"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "value": [
                { "displayName": "Plain", "color": "none" },
                { "displayName": "Team", "color": "preset7" },
                { "displayName": "Odd", "color": "preset99" },
            ] })))
            .expect(1)
            .mount(&server)
            .await;

        refresh(
            &http(),
            &dir,
            &KEY,
            &accounts(Provider::Microsoft, "m"),
            None,
            &GoogleTokens::default(),
            BOTH,
            NOW,
            &apis(&server),
        )
        .await;
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].unread, 3);
        assert_eq!(
            kept.mail[0].rows,
            Some(vec![Row {
                id: "i1".into(),
                from: "eva@example.org".into(),
                subject: String::new(),
                snippet: "Hello there".into(),
                received: NOW - 3_600_000,
                unread: true,
            }])
        );
        assert_eq!(
            kept.calendars[0].events,
            Some(vec![
                Event {
                    id: "e1".into(),
                    title: "Standup".into(),
                    start: When::At(1_798_444_800_000),
                    end: When::At(1_798_445_700_000),
                    place: "Room 1".into(),
                    color: Some("#4cb4e7".into()),
                },
                Event {
                    id: "e2".into(),
                    title: "Holiday".into(),
                    start: When::Day("2026-12-31".into()),
                    end: When::Day("2027-01-02".into()),
                    place: String::new(),
                    color: None,
                },
            ])
        );
    }

    #[tokio::test]
    async fn refreshes_google_events_with_the_ids_the_app_uses() {
        let dir = temp_dir("google-calendar");
        let server = MockServer::start().await;
        let feed = Feed {
            mail: vec![mailbox("g", None)],
            calendars: vec![
                calendar("g", "me@example.com", Loader::Google, None),
                calendar("ics:1", "ics:1", Loader::App, Some(vec![event("kept")])),
            ],
            ..Feed::default()
        };
        put(&dir, &KEY, feed, &[], BOTH, NOW - 1000).unwrap();
        Mock::given(method("GET"))
            .and(path("/calendar/calendars/me%40example.com/events"))
            .and(query_param("singleEvents", "true"))
            .and(query_param("timeZone", "UTC"))
            .and(query_param("timeMax", "2027-01-26T12:00:00Z"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [
                {
                    "id": "e1_20261228", "summary": "Yoga", "location": "Studio",
                    "colorId": "11",
                    "start": { "dateTime": "2026-12-28T08:00:00Z" },
                    "end": { "dateTime": "2026-12-28T09:00:00Z" },
                },
                {
                    "id": "e2",
                    "start": { "date": "2026-12-31" }, "end": { "date": "2027-01-01" },
                },
                {
                    "id": "no", "summary": "Declined",
                    "start": { "date": "2026-12-31" }, "end": { "date": "2027-01-01" },
                    "attendees": [{ "self": true, "responseStatus": "declined" }],
                },
            ] })))
            .mount(&server)
            .await;
        let agenda = Present {
            mail: false,
            agenda: true,
            unread: false,
        };
        refresh(
            &http(),
            &dir,
            &KEY,
            &accounts(Provider::Google, "g"),
            None,
            &google("g"),
            agenda,
            NOW,
            &apis(&server),
        )
        .await;
        let kept = load(&dir, &KEY).unwrap();
        let events = kept.calendars[0].events.clone().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].id, "me%40example.com/e1_20261228");
        assert_eq!(events[0].place, "Studio");
        assert_eq!(events[0].color.as_deref(), Some("#d50000"));
        assert_eq!(events[1].color, None);
        assert_eq!(events[1].start, When::Day("2026-12-31".into()));
        // Only the app knows these.
        assert_eq!(kept.calendars[1].events, Some(vec![event("kept")]));
        // No Inbox widget: no mail asked for.
        let asked = server.received_requests().await.unwrap();
        assert!(!asked.iter().any(|r| r.url.path().starts_with("/gmail")));
    }

    #[tokio::test]
    async fn an_account_that_fails_keeps_its_rows_and_says_when_it_needs_the_user() {
        let dir = temp_dir("failing");
        let server = MockServer::start().await;
        let feed = Feed {
            mail: vec![
                mailbox("busy", Some(vec![row("m1", 1)])),
                mailbox("out", Some(vec![row("m2", 2)])),
            ],
            ..Feed::default()
        };
        put(&dir, &KEY, feed, &[], BOTH, NOW - 1000).unwrap();
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let mut both = accounts(Provider::Google, "busy");
        both.extend(accounts(Provider::Google, "out"));
        let tokens = GoogleTokens {
            sign_in: ["out".to_string()].into(),
            ..google("busy")
        };
        refresh(
            &http(),
            &dir,
            &KEY,
            &both,
            None,
            &tokens,
            BOTH,
            NOW,
            &apis(&server),
        )
        .await;
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].rows, Some(vec![row("m1", 1)]));
        assert!(!kept.mail[0].sign_in);
        assert_eq!(kept.mail[0].updated, NOW - 1000);
        assert_eq!(kept.mail[1].rows, Some(vec![row("m2", 2)]));
        assert!(kept.mail[1].sign_in);
    }

    #[tokio::test]
    async fn what_the_app_hands_over_meanwhile_wins() {
        let dir = temp_dir("race");
        let server = MockServer::start().await;
        let with = |rows| Feed {
            mail: vec![mailbox("g", rows)],
            ..Feed::default()
        };
        put(
            &dir,
            &KEY,
            with(Some(vec![row("old", 1)])),
            &[],
            BOTH,
            NOW - 1000,
        )
        .unwrap();
        Mock::given(method("GET"))
            .and(path("/gmail/labels/INBOX"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({ "messagesUnread": 0 }))
                    .set_delay(std::time::Duration::from_millis(300)),
            )
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/gmail/messages"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
            .mount(&server)
            .await;
        let (http, apis) = (http(), apis(&server));
        let (accounts, google) = (accounts(Provider::Google, "g"), google("g"));
        let refreshing = refresh(
            &http, &dir, &KEY, &accounts, None, &google, BOTH, NOW, &apis,
        );
        let app = async {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            put(
                &dir,
                &KEY,
                with(Some(vec![row("from the app", 5)])),
                &[],
                BOTH,
                NOW + 100,
            )
            .unwrap();
        };
        tokio::join!(refreshing, app);
        let kept = load(&dir, &KEY).unwrap();
        assert_eq!(kept.mail[0].rows, Some(vec![row("from the app", 5)]));
    }
}
