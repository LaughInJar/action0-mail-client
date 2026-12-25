//! Send later and Snooze from the Android background check, for IMAP
//! accounts: drafts marked with a time that are due go out over SMTP (see
//! `crate::scheduled`), like the app sends them: without the marker and
//! the Bcc header, dated now, with a copy in Sent unless the server keeps
//! one, and the draft deleted. Snoozed mail that's due goes back into the
//! Inbox.
//!
//! Once the SMTP server has taken a mail, it's sent, whatever happens to
//! its copy: a draft left behind would go out a second time. So would one
//! the server may have taken (the connection broke off before its answer):
//! that one isn't scheduled any more, and the user gets to know.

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
use crate::scheduled::{Marker, Run, parse_iso_utc, rewrite_headers, rfc5322_utc};

/// Sends the account's due drafts. `saves_sent`: the server keeps a copy
/// of sent mail itself (Gmail). `settled`: drafts that must never be sent
/// again, though they still look scheduled (their UIDVALIDITY and UID);
/// those this run couldn't put away are added.
pub async fn send_due<S: Transport>(
    session: &mut ImapSession<S>,
    smtp_login: &Login<'_>,
    tls: &Connector,
    saves_sent: bool,
    device: &str,
    now: u64,
    settled: &mut Vec<String>,
) -> Result<Run, MailServerError> {
    let account = Account::default();
    let tree = folders::tree(session, &account).await?;
    let Some(drafts) = tree
        .role(Role::Drafts)
        .filter(|folder| folder.selectable)
        .cloned()
    else {
        return Ok(Run::default());
    };
    let sent_folder = tree.role(Role::Sent).filter(|_| !saves_sent).cloned();
    let validity = session
        .open_folder(&drafts.raw, Access::ReadWrite)
        .await?
        .mailbox
        .uid_validity
        .unwrap_or_default();
    let key_of = |uid: u32| format!("{validity}:{uid}");
    let search = Command::new(format!("UID SEARCH UNDELETED HEADER {SEND_AT_HEADER} \"\""));
    let uids = proto::search(session, &search)
        .await?
        .map_err(|refused| refused.error)?;
    if uids.is_empty() {
        return Ok(Run::default());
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
        .filter(|uid| !settled.contains(&key_of(*uid)))
        .collect();
    due.sort_unstable();
    let mut run = Run::default();
    for uid in due {
        // One mail's trouble is its own: the others go all the same.
        let Ok(raw) = body_of(session, &drafts, uid).await else {
            run.failed = true;
            continue;
        };
        let Some(raw) = raw else { continue };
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
        let put_away = match smtp::send(smtp_login, tls, &Envelope { from, to }, &outgoing).await {
            Ok(()) => {
                run.subjects.push(info.subject);
                // The copy keeps its Bcc, like the app's.
                file_sent(
                    session,
                    &account,
                    &drafts,
                    sent_folder.as_ref(),
                    uid,
                    message,
                    now,
                )
                .await
            }
            Err(error) if error.kind == ErrorKind::Unconfirmed => {
                run.unsure.push(info.subject);
                unschedule(session, &account, &drafts, uid, &raw, now).await
            }
            // Refused for good: the app says why when it's opened.
            Err(error) if matches!(error.kind, ErrorKind::Rejected | ErrorKind::TooBig) => continue,
            Err(_) => {
                run.failed = true;
                continue;
            }
        };
        if put_away.is_err() {
            settled.push(key_of(uid));
        }
    }
    Ok(run)
}

/// A draft's whole text; `None` if it's gone.
async fn body_of<S: Transport>(
    session: &mut ImapSession<S>,
    drafts: &Folder,
    uid: u32,
) -> Result<Option<Vec<u8>>, MailServerError> {
    session.open_folder(&drafts.raw, Access::ReadWrite).await?;
    let rows = list::fetch(session, &[uid], "UID BODY.PEEK[]").await?;
    Ok(rows.get(&uid).and_then(|row| row.body.clone()))
}

/// Takes the send time off a draft: it's stored again without it, and the
/// one that has it goes.
async fn unschedule<S: Transport>(
    session: &mut ImapSession<S>,
    account: &Account,
    drafts: &Folder,
    uid: u32,
    raw: &[u8],
    now: u64,
) -> Result<(), MailServerError> {
    write::append(
        session,
        account,
        &folder_id(&drafts.path),
        &["\\Draft".to_string(), "\\Seen".to_string()],
        rewrite_headers(raw, &[SEND_AT_HEADER], None),
        i64::try_from(now).unwrap_or_default(),
    )
    .await?;
    session.open_folder(&drafts.raw, Access::ReadWrite).await?;
    write::store(session, &[uid], '+', "\\Deleted").await?;
    write::expunge(session, &[uid]).await?;
    Ok(())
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
/// (`$A0Back`), its time's keyword cleared. The mark comes first: mail
/// that has it but is still in the Snoozed folder was on its way when
/// something failed, and is due.
pub async fn wake_due<S: Transport>(
    session: &mut ImapSession<S>,
    now: u64,
) -> Result<Run, MailServerError> {
    let tree = folders::tree(session, &Account::default()).await?;
    let (Some(snoozed), Some(inbox)) = (
        tree.role(Role::Snoozed)
            .filter(|folder| folder.selectable)
            .cloned(),
        tree.role(Role::Inbox).cloned(),
    ) else {
        return Ok(Run::default());
    };
    session.open_folder(&snoozed.raw, Access::ReadWrite).await?;
    let uids = proto::search(session, &Command::new("UID SEARCH UNDELETED"))
        .await?
        .map_err(|refused| refused.error)?;
    if uids.is_empty() {
        return Ok(Run::default());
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
        let back = match parse::snoozed_until(&row.keywords) {
            Some(until) => parse_iso_utc(&until).is_some_and(|at| at <= now),
            None => parse::is_back(&row.keywords),
        };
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
        return Ok(Run::default());
    }
    due.sort_unstable();
    old.sort();
    old.dedup();
    let clear = [old, vec!["\\Seen".to_string()]].concat().join(" ");
    write::store(session, &due, '+', BACK_KEYWORD).await?;
    write::store(session, &due, '-', &clear).await?;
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
    Ok(Run {
        subjects,
        ..Run::default()
    })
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

    const FOLDERS: &str = "
        S: * LIST (\\HasNoChildren) \"/\" INBOX
        S: * LIST (\\HasNoChildren \\Drafts) \"/\" Drafts
        S: * LIST (\\HasNoChildren) \"/\" \"Snoozed (action0)\"
    ";

    #[tokio::test]
    async fn marks_mail_before_it_moves_back_and_takes_what_got_stuck() {
        let now = parse_iso_utc("2026-11-03T07:00:00Z").unwrap();
        let script = format!(
            "
            C: A0003 LIST \"\" \"*\"
            {FOLDERS}
            S: A0003 OK done
            C: A0004 SELECT \"Snoozed (action0)\"
            S: * 4 EXISTS
            S: * OK [UIDVALIDITY 5] ok
            S: A0004 OK [READ-WRITE] done
            C: A0005 UID SEARCH UNDELETED
            S: * SEARCH 1 2 3 4
            S: A0005 OK done
            C: A0006 UID FETCH 1:4 (UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT)])
            {}
            S: A0006 OK done
            C: A0007 UID STORE 1:2 +FLAGS.SILENT ($A0Back)
            S: A0007 OK done
            C: A0008 UID STORE 1:2 -FLAGS.SILENT ($A0Snooze-20261103T0700Z \\Seen)
            S: A0008 OK done
            C: A0009 UID MOVE 1:2 \"INBOX\"
            S: A0009 OK done
            ",
            [
                (1, "$A0Snooze-20261103T0700Z", "Due"),
                (2, "$A0Back", "Stuck"),
                (3, "$A0Snooze-20261103T0701Z", "Wait"),
                (4, "\\Seen", "Own"),
            ]
            .map(|(uid, flags, subject)| {
                let header = format!("Subject: {subject}");
                format!(
                    "S: * {uid} FETCH (UID {uid} FLAGS ({flags}) BODY[HEADER.FIELDS (SUBJECT)] {{{}}}
                    S: {header}
                    S:
                    S: )",
                    header.len() + 4,
                )
            })
            .join("\n"),
        );
        let (mut session, server) = logged_in("IMAP4rev1 MOVE UIDPLUS", &script).await;
        let run = wake_due(&mut session, now).await;
        server.await.unwrap().unwrap();
        let mut subjects = run.unwrap().subjects;
        subjects.sort();
        assert_eq!(subjects, vec!["Due", "Stuck"]);
    }

    /// An SMTP server that plays `ends`, one connection each: what happens
    /// after the mail's text (the closing "." included).
    async fn smtp_server(
        ends: &[&str],
    ) -> (
        super::super::account::MailServer,
        Connector,
        tokio::task::JoinHandle<Result<(), String>>,
    ) {
        use crate::imap::testing::{acceptor, play, read_line, self_signed};
        let certificate = self_signed(&["localhost"]);
        let pin = crate::imap::tls::fingerprint(&certificate.0);
        let tls = acceptor(certificate);
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let ends: Vec<String> = ends.iter().map(|end| end.to_string()).collect();
        let task = tokio::spawn(async move {
            for end in ends {
                let (tcp, _) = listener.accept().await.map_err(|e| e.to_string())?;
                let mut stream = tls.accept(tcp).await.map_err(|e| e.to_string())?;
                play(
                    &mut stream,
                    "
                    S: 220 ready
                    C: EHLO [127.0.0.1]
                    S: 250-hello
                    S: 250 AUTH PLAIN
                    C: AUTH PLAIN AHVzZXIAcGFzcw==
                    S: 235 ok
                    C: MAIL FROM:<max@example.org>
                    S: 250 ok
                    C: RCPT TO:<anna@example.org>
                    S: 250 ok
                    C: DATA
                    S: 354 go
                    ",
                )
                .await?;
                while read_line(&mut stream).await? != "." {}
                play(&mut stream, &end).await?;
            }
            Ok(())
        });
        let server = super::super::account::MailServer {
            host: "127.0.0.1".into(),
            port,
            security: super::super::account::Security::Tls,
        };
        (server, Connector::new(Some(&pin)).unwrap(), task)
    }

    /// Scheduled mail as it lies in Drafts.
    fn scheduled_mail(subject: &str) -> String {
        format!(
            "From: max@example.org\nTo: anna@example.org\nSubject: {subject}\nX-Action0-Send-At: 2026-11-03T06:59:00.000Z; by=me\n\nHi"
        )
    }

    /// The script's lines for the whole text of draft `uid`.
    fn body_lines(tag: &str, uid: u32, mail: &str) -> String {
        let lines: String = mail.lines().map(|line| format!("S:{line}\n")).collect();
        // The script leaves out one space after "S:".
        let lines = lines.replace("S:", "S: ");
        format!(
            "C: {tag} UID FETCH {uid} (UID BODY.PEEK[])
            S: * 1 FETCH (UID {uid} BODY[] {{{}}}
            {lines}
            S: )
            S: {tag} OK done",
            mail.replace('\n', "\r\n").len() + 2,
        )
    }

    async fn send(
        script: &str,
        ends: &[&str],
        settled: &mut Vec<String>,
    ) -> Result<Run, MailServerError> {
        let (smtp, tls, mails) = smtp_server(ends).await;
        let (mut session, server) = logged_in("IMAP4rev1 MOVE UIDPLUS", script).await;
        let login = Login {
            server: &smtp,
            username: "user",
            secret: super::super::session::Secret::Password("pass"),
        };
        let now = parse_iso_utc("2026-11-03T07:00:00Z").unwrap();
        let run = send_due(&mut session, &login, &tls, false, "me", now, settled).await;
        mails.await.unwrap().unwrap();
        drop(session);
        server.await.unwrap().unwrap();
        run
    }

    /// Drafts 1 and 2 are due.
    fn two_due() -> String {
        let marker = "X-Action0-Send-At: 2026-11-03T06:59:00.000Z; by=me";
        let row = |uid: u32| {
            format!(
                "S: * {uid} FETCH (UID {uid} BODY[HEADER.FIELDS (X-ACTION0-SEND-AT)] {{{}}}
                S: {marker}
                S:
                S: )",
                marker.len() + 4,
            )
        };
        format!(
            "
            C: A0003 LIST \"\" \"*\"
            {FOLDERS}
            S: A0003 OK done
            C: A0004 SELECT \"Drafts\"
            S: * 2 EXISTS
            S: * OK [UIDVALIDITY 3] ok
            S: A0004 OK [READ-WRITE] done
            C: A0005 UID SEARCH UNDELETED HEADER X-Action0-Send-At \"\"
            S: * SEARCH 1 2
            S: A0005 OK done
            C: A0006 UID FETCH 1:2 (UID BODY.PEEK[HEADER.FIELDS (X-ACTION0-SEND-AT)])
            {}
            {}
            S: A0006 OK done",
            row(1),
            row(2),
        )
    }

    #[tokio::test]
    async fn one_refused_draft_doesnt_keep_the_others() {
        let script = format!(
            "{}
            {}
            {}
            C: A0009 UID STORE 2 +FLAGS.SILENT (\\Deleted)
            S: A0009 OK done
            C: A0010 UID EXPUNGE 2
            S: A0010 OK done
            ",
            two_due(),
            body_lines("A0007", 1, &scheduled_mail("One")),
            body_lines("A0008", 2, &scheduled_mail("Two")),
        );
        let mut settled = Vec::new();
        let run = send(
            &script,
            &["S: 451 4.7.1 Greylisted", "S: 250 ok"],
            &mut settled,
        )
        .await
        .unwrap();
        assert_eq!(run.subjects, vec!["Two"]);
        assert!(run.failed);
        assert!(run.unsure.is_empty() && settled.is_empty());
    }

    #[tokio::test]
    async fn mail_that_may_be_out_is_never_sent_again() {
        // Its marker can't be taken off either: remembered as settled.
        let plain = scheduled_mail("One")
            .replace("X-Action0-Send-At: 2026-11-03T06:59:00.000Z; by=me\n", "")
            .replace('\n', "\r\n");
        let script = format!(
            "{}
            {}
            C: A0008 APPEND \"Drafts\" (\\Draft \\Seen) \"03-Nov-2026 07:00:00 +0000\" {{{}}}
            S: A0008 NO [OVERQUOTA] full
            ",
            two_due(),
            body_lines("A0007", 1, &scheduled_mail("One")),
            plain.len() + 2,
        );
        let mut settled = vec!["3:2".to_string()];
        // The connection ends after the mail, without an answer.
        let run = send(&script, &[""], &mut settled).await.unwrap();
        assert_eq!(run.unsure, vec!["One"]);
        assert!(run.subjects.is_empty() && !run.failed);
        assert_eq!(settled, vec!["3:2", "3:1"]);
    }

    #[tokio::test]
    async fn a_draft_loses_its_time_by_being_stored_again() {
        let mail = scheduled_mail("One").replace('\n', "\r\n");
        let plain = mail.replace("X-Action0-Send-At: 2026-11-03T06:59:00.000Z; by=me\r\n", "");
        let lines: String = plain.lines().map(|line| format!("C: {line}\n")).collect();
        let script = format!(
            "
            C: A0003 LIST \"\" \"*\"
            {FOLDERS}
            S: A0003 OK done
            C: A0004 APPEND \"Drafts\" (\\Draft \\Seen) \"{}\" {{{}}}
            S: + go
            {lines}
            S: A0004 OK [APPENDUID 3 8] done
            C: A0005 SELECT \"Drafts\"
            S: * 1 EXISTS
            S: * OK [UIDVALIDITY 3] ok
            S: A0005 OK [READ-WRITE] done
            C: A0006 UID STORE 7 +FLAGS.SILENT (\\Deleted)
            S: A0006 OK done
            C: A0007 UID EXPUNGE 7
            S: A0007 OK done
            ",
            proto::date_time(i64::try_from(NOW).unwrap()),
            plain.len(),
        );
        let (mut session, server) = logged_in("IMAP4rev1 UIDPLUS", &script).await;
        let account = Account::default();
        let tree = folders::tree(&mut session, &account).await.unwrap();
        let drafts = tree.role(Role::Drafts).unwrap();
        let done = unschedule(&mut session, &account, drafts, 7, mail.as_bytes(), NOW).await;
        server.await.unwrap().unwrap();
        done.unwrap();
    }
}
