//! Send later and Snooze from the Android background check, for IMAP
//! accounts: drafts marked with a time that are due go out over SMTP (see
//! `crate::scheduled`), like the app sends them: without the marker and
//! the Bcc header, dated now, with a copy in Sent unless the server keeps
//! one, and the draft deleted. Snoozed mail that's due goes back into the
//! Inbox.
//!
//! Once the SMTP server has taken a mail, it's sent, whatever happens to
//! its copy: a draft left behind would go out a second time.

use super::error::{ErrorKind, MailServerError};
use super::folders::{self, Folder};
use super::ids::folder_id;
use super::list;
use super::model::Role;
use super::parse::{self, BACK_KEYWORD, HeaderInfo, SEND_AT_HEADER};
use super::proto::{self, Command, quote};
use super::session::{Access, ImapSession, Login, Transport};
use super::smtp::{self, Envelope};
use super::state::Account;
use super::tls::Connector;
use super::write;
use crate::scheduled::{Marker, parse_iso_utc, rewrite_headers, rfc5322_utc};

/// Sends the account's due drafts; the subjects of those that went out.
/// `saves_sent`: the server keeps a copy of sent mail itself (Gmail).
pub async fn send_due<S: Transport>(
    session: &mut ImapSession<S>,
    smtp_login: &Login<'_>,
    tls: &Connector,
    saves_sent: bool,
    device: &str,
    now: u64,
) -> Result<Vec<String>, MailServerError> {
    let account = Account::default();
    let tree = folders::tree(session, &account).await?;
    let Some(drafts) = tree
        .role(Role::Drafts)
        .filter(|folder| folder.selectable)
        .cloned()
    else {
        return Ok(Vec::new());
    };
    let sent_folder = tree.role(Role::Sent).filter(|_| !saves_sent).cloned();
    session.open_folder(&drafts.raw, Access::ReadWrite).await?;
    let search = Command::new(format!("UID SEARCH UNDELETED HEADER {SEND_AT_HEADER} \"\""));
    let uids = proto::search(session, &search)
        .await?
        .map_err(|refused| refused.error)?;
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    let items = format!(
        "UID BODY.PEEK[HEADER.FIELDS ({})]",
        SEND_AT_HEADER.to_ascii_uppercase()
    );
    let mut due: Vec<u32> = list::fetch(session, &uids, &items)
        .await?
        .into_values()
        .filter(|row| {
            HeaderInfo::read(&row.header)
                .send_at
                .and_then(|value| Marker::parse(&value))
                .is_some_and(|marker| marker.is_due(now, device))
        })
        .map(|row| row.uid)
        .collect();
    due.sort_unstable();
    let mut sent = Vec::new();
    for uid in due {
        // What went out before still counts if the connection breaks.
        let Ok(rows) = list::fetch(session, &[uid], "UID BODY.PEEK[]").await else {
            break;
        };
        let Some(raw) = rows.get(&uid).and_then(|row| row.body.clone()) else {
            continue;
        };
        let message = rewrite_headers(&raw, &[SEND_AT_HEADER], Some(&rfc5322_utc(now)));
        let info = HeaderInfo::read(&message);
        let Some(from) = info.from.as_ref().map(|from| from.address.clone()) else {
            continue;
        };
        let to: Vec<String> = info
            .to
            .iter()
            .chain(&info.cc)
            .chain(&info.bcc)
            .map(|address| address.address.clone())
            .collect();
        let outgoing = rewrite_headers(&message, &["Bcc"], None);
        match smtp::send(smtp_login, tls, &Envelope { from, to }, &outgoing).await {
            Ok(()) => {}
            // This mail is the trouble, not the server: the others can go.
            Err(error) if matches!(error.kind, ErrorKind::Rejected | ErrorKind::TooBig) => continue,
            Err(_) => break,
        }
        sent.push(info.subject);
        // The copy keeps its Bcc, like the app's.
        if file_sent(
            session,
            &account,
            &drafts,
            sent_folder.as_ref(),
            uid,
            message,
            now,
        )
        .await
        .is_err()
        {
            break;
        }
    }
    Ok(sent)
}

/// Files a sent draft (Drafts is open): `message` as a copy into `sent`,
/// then the draft goes. If the copy fails (no room, say), the draft becomes
/// it; if that fails too, there's no copy, but the draft goes all the same.
async fn file_sent<S: Transport>(
    session: &mut ImapSession<S>,
    account: &Account,
    drafts: &Folder,
    sent: Option<&Folder>,
    uid: u32,
    message: Vec<u8>,
    now: u64,
) -> Result<(), MailServerError> {
    if let Some(sent) = sent {
        let copied = write::append(
            session,
            account,
            &folder_id(&sent.path),
            &["\\Seen".to_string()],
            message,
            i64::try_from(now).unwrap_or_default(),
        )
        .await;
        session.open_folder(&drafts.raw, Access::ReadWrite).await?;
        if copied.is_err() {
            // Not a draft any more: its marker doesn't count then either.
            // (Not every server lets it be cleared.)
            let _ = write::store(session, &[uid], '-', "\\Draft").await;
            let target = quote(&sent.raw);
            if session.capabilities.has("MOVE") {
                let command = Command::new(format!("UID MOVE {uid} {target}"));
                if proto::run(session, &command, |_| {}).await.is_ok() {
                    return Ok(());
                }
            } else {
                let command = Command::new(format!("UID COPY {uid} {target}"));
                let _ = proto::run(session, &command, |_| {}).await;
            }
        }
    }
    write::store(session, &[uid], '+', "\\Deleted").await?;
    write::expunge(session, &[uid]).await?;
    Ok(())
}

/// Snoozed mail that's due goes back into the Inbox, unread and marked
/// (`$A0Back`), its time's keyword cleared; its subjects.
pub async fn wake_due<S: Transport>(
    session: &mut ImapSession<S>,
    now: u64,
) -> Result<Vec<String>, MailServerError> {
    let tree = folders::tree(session, &Account::default()).await?;
    let (Some(snoozed), Some(inbox)) = (
        tree.role(Role::Snoozed)
            .filter(|folder| folder.selectable)
            .cloned(),
        tree.role(Role::Inbox).cloned(),
    ) else {
        return Ok(Vec::new());
    };
    session.open_folder(&snoozed.raw, Access::ReadWrite).await?;
    let uids = proto::search(session, &Command::new("UID SEARCH UNDELETED"))
        .await?
        .map_err(|refused| refused.error)?;
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = list::fetch(
        session,
        &uids,
        "UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT)]",
    )
    .await?;
    let mut due: Vec<u32> = Vec::new();
    let mut old: Vec<String> = Vec::new();
    let mut subjects = Vec::new();
    for row in rows.into_values() {
        let back = parse::snoozed_until(&row.keywords)
            .and_then(|until| parse_iso_utc(&until))
            .is_some_and(|at| at <= now);
        if !back {
            continue;
        }
        due.push(row.uid);
        old.extend(
            row.keywords
                .iter()
                .filter(|keyword| {
                    keyword
                        .get(..parse::SNOOZE_PREFIX.len())
                        .is_some_and(|start| start.eq_ignore_ascii_case(parse::SNOOZE_PREFIX))
                })
                .cloned(),
        );
        subjects.push(HeaderInfo::read(&row.header).subject);
    }
    if due.is_empty() {
        return Ok(Vec::new());
    }
    due.sort_unstable();
    old.sort();
    old.dedup();
    let clear = [old, vec!["\\Seen".to_string()]].concat().join(" ");
    write::store(session, &due, '-', &clear).await?;
    write::store(session, &due, '+', BACK_KEYWORD).await?;
    for set in proto::uid_sets(&due) {
        if session.capabilities.has("MOVE") {
            let command = Command::new(format!("UID MOVE {set} {}", quote(&inbox.raw)));
            proto::run(session, &command, |_| {}).await?;
        } else {
            let command = Command::new(format!("UID COPY {set} {}", quote(&inbox.raw)));
            proto::run(session, &command, |_| {}).await?;
        }
    }
    if !session.capabilities.has("MOVE") {
        write::store(session, &due, '+', "\\Deleted").await?;
        write::expunge(session, &due).await?;
    }
    Ok(subjects)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imap::testing::logged_in;

    const MAIL: &[u8] = b"Subject: Report\r\n\r\nHi\r\n";
    const NOW: u64 = 1_792_000_000_000;

    /// Files the sent draft 7 on a server that refuses the copy into Sent,
    /// which then plays `rest`.
    async fn file_without_copy(capabilities: &str, rest: &str) {
        let script = format!(
            "
            C: A0003 LIST \"\" \"*\"
            S: * LIST (\\HasNoChildren) \"/\" INBOX
            S: * LIST (\\HasNoChildren \\Drafts) \"/\" Drafts
            S: * LIST (\\HasNoChildren \\Sent) \"/\" Sent
            S: A0003 OK done
            C: A0004 APPEND \"Sent\" (\\Seen) \"{}\" {{{}}}
            S: A0004 NO [OVERQUOTA] Quota exceeded
            C: A0005 SELECT \"Drafts\"
            S: * 1 EXISTS
            S: * OK [UIDVALIDITY 3] ok
            S: A0005 OK [READ-WRITE] done
            C: A0006 UID STORE 7 -FLAGS.SILENT (\\Draft)
            S: A0006 OK done
            {rest}",
            proto::date_time(i64::try_from(NOW).unwrap()),
            MAIL.len(),
        );
        let (mut session, server) = logged_in(capabilities, &script).await;
        let account = Account::default();
        let tree = folders::tree(&mut session, &account).await.unwrap();
        let filed = file_sent(
            &mut session,
            &account,
            tree.role(Role::Drafts).unwrap(),
            tree.role(Role::Sent),
            7,
            MAIL.to_vec(),
            NOW,
        )
        .await;
        server.await.unwrap().unwrap();
        filed.unwrap();
    }

    #[tokio::test]
    async fn a_sent_draft_becomes_the_copy_that_failed() {
        file_without_copy(
            "IMAP4rev1 MOVE UIDPLUS",
            "
            C: A0007 UID MOVE 7 \"Sent\"
            S: A0007 OK done
            ",
        )
        .await;
    }

    #[tokio::test]
    async fn a_sent_draft_never_stays_to_go_out_again() {
        file_without_copy(
            "IMAP4rev1 UIDPLUS",
            "
            C: A0007 UID COPY 7 \"Sent\"
            S: A0007 NO [OVERQUOTA] Quota exceeded
            C: A0008 UID STORE 7 +FLAGS.SILENT (\\Deleted)
            S: A0008 OK done
            C: A0009 UID EXPUNGE 7
            S: A0009 OK done
            ",
        )
        .await;
    }
}
