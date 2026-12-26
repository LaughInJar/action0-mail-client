# Calendar servers (CalDAV)

Calendars on a CalDAV server (RFC 4791): a mail server account's own (Fastmail, iCloud, mailbox.org, GMX, Posteo, Nextcloud, your own server), or a calendar-only server added in the calendar column. CalDAV servers don't let web pages read them (no CORS), so this works only in the desktop and Android apps; the web app greys out "Add calendar server…" with a note. Like IMAP, there's no proxy and nothing on disk: the native side carries the requests and keeps the logins, the TypeScript providers speak DAV, iCalendar and vCard, and calendars and contacts are kept in memory. The same login's CardDAV address books are the account's contacts.

- [Pieces](#pieces)
- [Setting up a server](#setting-up-a-server)
- [The native side](#the-native-side)
- [The provider](#the-provider)
- [Invitations and guests](#invitations-and-guests)
- [Contacts](#contacts)
- [Testing](#testing)
- [Limits](#limits)

## Pieces

| Where                                             | What                                                                                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/accounts/calendarServer.ts`                  | Provider-neutral shapes: candidates, setup, login, `CalendarServerInfo`, and the `CalendarServers` interface the dialogs use (failures are `MailServerError`s)                                |
| `src/providers/caldav/bridge.ts`                  | The contract with the native side: discover, connect, servers, remove, forget certificate, and `request` (any method, every HTTP status comes back)                                           |
| `src/providers/caldav/servers.ts`                 | `createCalendarServers`: the connected servers, listed once and kept current (`info(key)`, `current()`, `subscribe`)                                                                          |
| `src/providers/caldav/dav.ts`                     | DAV request bodies (calendars, ETags, `sync-collection`, `calendar-multiget`) and the `multistatus` parser                                                                                    |
| `src/providers/caldav/store.ts`                   | `DavStore`: one calendar's objects in memory, brought up to date by the change list or by ETags                                                                                               |
| `src/providers/caldav/CaldavCalendarProvider.ts`  | The `CalendarProvider`                                                                                                                                                                        |
| `src/providers/caldav/contacts.ts`                | `CardDavAddressBooks`: the address books (CardDAV) of a login with their names and write privilege, read and searched for address suggestions                                                 |
| `src/providers/caldav/CardDavContactsProvider.ts` | The `ContactsProvider` of a login: listing, conditional writes, exact undo                                                                                                                    |
| `src/providers/vcard/vcard.ts`                    | vCard reading (2.1, 3.0, 4.0), editing a card in place, new cards, and .vcf files for import and export                                                                                       |
| `src/providers/caldav/itip.ts`                    | Invitation, update, cancellation and answer mails (iMIP) for servers that don't send them                                                                                                     |
| `src/providers/ical/icalendar.ts`                 | iCalendar reading (expansion of series, events, alarms) shared with iCal subscriptions, and writing (new events, changes, overrides, EXDATE, answers, generated time zones)                   |
| `src/app/caldav.ts`                               | Wiring: the servers, an IMAP account's calendar and contacts, calendar-only sources (calendars and contacts), which account sends a calendar mail, and the mails' texts in the app's language |
| `src/data/calendarServers.ts`                     | `CalendarServersContext` for the UI (`null` in the web app)                                                                                                                                   |
| `src/ui/calendar/CalendarServerDialog.tsx`        | Set up, change or remove a server; the certificate step                                                                                                                                       |
| `src/ui/accounts/CalendarStepDialog.tsx`          | After a mail server account connects: its calendars are looked for and offered                                                                                                                |
| `src/platform/native/caldav.ts`                   | The bridge over Tauri commands                                                                                                                                                                |
| `src-tauri/src/caldav/`                           | The native side: `caldav.vault`, discovery, the setup walk, authenticated requests with the account's pinned certificate                                                                      |

## Setting up a server

A mail server account's calendar source exists from the start with `setup: "server"` and access `missing`; the calendar column offers **Set up calendar** (and so does an invitation mail), and the contacts' column **Set up calendar and contacts** (its contacts source works the same way). New accounts get the question right after the mail connects, in a dialog of its own over their Inbox (`CalendarStepDialog`, opened by the UI store's `calendarStep`), so the account is there whatever comes of it: the server is looked for without the login and named ("This account's calendar server seems to be …"), and the user picks **Show them** (action0 signs in there with the mail password) or **Not now** (nothing was sent; a connection that's still being made is forgotten again).

1. **Discover** (`caldav_discover`), without the login: the first of these that is a calendar server (it answers a `PROPFIND` with 207 or asks for a login with 401; 10 seconds each): a table of providers action0 knows (iCloud, Fastmail, mailbox.org, GMX, web.de, Posteo, Yahoo, Zoho; taken without asking), the domain's DNS (`_caldavs._tcp` SRV with its TXT `path=`, desktop only), `https://<domain>/.well-known/caldav` (RFC 6764), then the mail server's host. A server with a certificate the system doesn't trust is only taken if no other answers. The dialog shows what was found and lets the user change it.
2. **Connect** (`caldav_connect`): `current-user-principal` (a bare `/` is tried at `/.well-known/caldav` first), then the principal's `calendar-home-set`, `calendar-user-address-set` and display name, then `OPTIONS` on the home: `calendar-auto-schedule` in the `DAV` header means the server schedules itself (RFC 6638). It's kept in `caldav.vault`; failures say why (untrusted certificate, refused login, TLS, unreachable, no CalDAV there).
3. The login is the mail account's (password, or the Yahoo/AOL token as Bearer) or a separate one. A certificate the system doesn't trust is shown and can be trusted for that server, like IMAP's ([imap.md](imap.md#certificates-and-tls)).

**Where the login may go** (`Reach` in `http.rs`). The server itself says where the user's calendars are (redirects, `current-user-principal`, the homes), so without a limit it could have the password sent anywhere. The setup walk only follows such addresses:

- on the registered domain of the address the user chose (`caldav.example.com` and `dav.example.com`, but not `example.net`). Anything else fails as `elsewhere` with the `host`; the UI asks "Sign in at … too?" and, if the user agrees, connects again with that host in `hosts`. Hosts a kept server already uses count as agreed. A contacts home on another domain is left out instead.
- encrypted. Addresses action0 found and addresses without a scheme are always https, and an `http://` address the server names is read as https. Only when the user types `http://` themselves and confirms the warning (`insecure`) does the login go to exactly that origin without encryption, for servers in one's own network.

`useCalendarConnect` (`src/ui/calendar/`) asks these questions, for the wizard, the account's dialog and calendar-only servers alike.

A calendar-only server (**Add calendar server…**) takes a name, an address, user name and password; it gets the key `caldav:<id>` and its own section in the calendar column (marked CalDAV), with the server settings behind the pencil: change the address or login, forget the certificate, remove.

## The native side

`src-tauri/src/caldav/` keeps one `CalendarServer` per source key in `caldav.vault` (same keychain key as the other vaults): principal, home, the user's address, the hosts the login may go to (origins of the final discovery URL, principal and home), the login (`SameAsMail` or a password), the pinned certificate and whether the server schedules. Removing a mail server account removes its calendar entry.

`caldav_request` is shaped like `net_fetch` (raw body; `{key, id, method, url, headers}` in the `x-a0-caldav` header; the answer framed with its final URL). It refuses addresses outside the server's hosts, drops any `Authorization` (and cookies, host, length) the UI sent and adds the login's own, follows redirects itself only within the hosts and never from https to http, and renews a Yahoo/AOL token once on 401. Every HTTP status comes back to the provider; only "no answer" rejects. Each server has its own HTTP client with its pinned certificate (`client_config` in `imap/tls.rs`, shared with IMAP).

## The provider

**Calendars**: `PROPFIND` (Depth 1) on the home: collections that are calendars and hold events, with display name, Apple's colour and order, write privilege and whether they keep a change list. The first writable one is the primary.

**Events**: each calendar's objects are kept in a `DavStore`: with `sync-collection` (RFC 6578) only changes since the last token are asked for; without it, a `PROPFIND` of ETags is compared. New and changed objects are fetched with `calendar-multiget`, 50 at a time. What's known is never thrown away on a hunch: the new token counts only once the changed objects are there; a refused token lists everything again, but fetches only what has another ETag; a busy server (408, 425, 429, 502, 503, 504) leaves everything as it is until the next check; a list cut short (507) goes on from its token. An answer that isn't a readable multistatus is an error (`calendarUnreadable`), not an empty list, and if one object spoils the answer for its batch, the batch is fetched one by one with `GET`. The contacts use the same store. A calendar is checked at most every 15 s unless a change forces it. `listEvents` expands every object over the range with ical.js (series with their changed occurrences, matched by UID; changed occurrences whose series isn't there, as when you're invited to one date only, are events of their own; generated time zones for TZIDs a server left out). Event ids are `<calendar URL>\n<object URL>\n<planned start ms>`; `seriesId` is the object URL; whose event it is and the user's answer come from ORGANIZER/ATTENDEE against the user's addresses (the account's, its From addresses, the server's calendar address).

**Writes** are `PUT` with `If-Match` (changes) or `If-None-Match: *` (new), and `DELETE` with `If-Match`. A 412 (changed elsewhere) reads the calendar again and fails as `eventChanged`, so nothing is overwritten. Scopes on a series: "this" adds an override (RECURRENCE-ID) or an EXDATE; "all" changes the series and moves its overrides, EXDATEs and RDATEs along, by the clock in the series' zone (`shiftSeries`); "this and following" writes a new object with its own UID from that occurrence on, then ends the series with UNTIL (COUNT is split, left-out dates counted), dropping later one-off changes. If ending the old one fails, the new one is deleted again, so nothing is ever missing. Undo puts the previous text back (or deletes what was created), the old series before the new one goes. New events get a VTIMEZONE for their zone, generated from what the browser knows (yearly rules from the year's daylight-saving changes). Descriptions are written as text plus `X-ALT-DESC` HTML; reminders as `VALARM` (up to 5).

## Invitations and guests

`guestNotices` depends on the server: `always` when it schedules (the editor says guests will be told); otherwise `ask` when a mail account sends from the user's address (`mailerFor` in `src/app/caldav.ts`: the account with that address or From address, if it has `calendarMail`), else `never` (the editor says nobody will be told).

Where action0 sends, it uses `sendCalendarMail` of that account (Gmail, Outlook through `sendMail` with MIME, IMAP over SMTP): REQUEST to the guests on creating and changing, CANCEL to removed guests and on deleting (one occurrence: with its RECURRENCE-ID), REPLY to the organizer on answering. A mail about one occurrence contains and describes only that one (`onlyOccurrence`). Guests who know the event get an "Updated" mail, new ones an "Invitation"; every change, undoing included, raises SEQUENCE, since guests' programs ignore versions they've seen. The text next to the iCalendar part is in the app's language.

The mails go out after the change is saved. If they can't be sent, the change stands: `WriteOptions.onUnsent` reports the error with a `resend`, and the app says the guests weren't told and offers **Send again**.

Invitation mails of IMAP accounts carry their iCalendar part (`Invitation.ics`). `findInvitation(uid, signal, ics)` looks the UID up in the calendars; if it isn't there, it returns the invitation from the mail as an event with `inCalendar: false`, and the bar says answering adds it to the default calendar (the one used last for new events in that account, else the primary). Answering then saves it there with the answer and `SCHEDULE-AGENT=CLIENT` on its organizer, and sends the REPLY by mail (so a scheduling server doesn't answer a second time). Events the server put into the calendar are answered by changing PARTSTAT; the server tells the organizer where it schedules. A guest's answer mail (`METHOD:REPLY`) for one of the user's events is taken into the event when the mail is opened (`applyReply`), where the server doesn't do that. Anyone can write such a mail, so `takeAnswer` (`itip.ts`) is strict: an answer only counts for the guest whose address the mail comes from; only for the occurrence it names (that one then gets a VEVENT of its own), or the whole event if it names none; and not if it's older than the last one taken in (its `DTSTAMP` is remembered as `X-ACTION0-ANSWERED` on the `ATTENDEE` and left out of the mails action0 sends). The event's `SEQUENCE` isn't compared: it also goes up when the user chose not to tell the guests, whose answers still count. The sender's address can be forged like in any mail; the reader's **Show original** has the checks.

## Contacts

The CardDAV address books (RFC 6352) of a login are found with the calendar server's login: the setup walk asks the principal for `addressbook-home-set` too, and where the principal has none, the provider's own contacts host from the known-providers table is walked (`carddav.fastmail.com`, `contacts.icloud.com`, `carddav.gmx.net`, `carddav.web.de`, Yahoo's). That host joins the server's `hosts`, so the login may go there. Servers set up before contacts existed are checked once (`caldav_find_contacts`, `contactsChecked`).

`CardDavAddressBooks` (`src/providers/caldav/contacts.ts`) lists the address books under the home (resourcetype `addressbook`, with display name and write privilege; listed again on every load of the contacts, so new ones appear) and keeps each in a `DavStore` (`kind: "addressbook"`: `addressbook-multiget` with `address-data`). Both users of a login share it, so its address books are read once:

- **The contacts** (`CardDavContactsProvider`, one per login: `accountContacts(account)` for a mail server account, `sources.contactsFor(info)` for a calendar-only server with address books). Every address book is listed with its contacts; a contact's id is its object URL, its version the ETag, its groups the card's CATEGORIES. Changes are conditional (`PUT` with `If-Match`, or `If-None-Match: *` for new `<uid>.vcf` cards; `DELETE` with `If-Match`), edit the card in place so everything action0 doesn't show stays byte for byte, and are undone exactly (the previous text, or the deleted cards, put back). A 412 reloads the address book and fails as `contactChanged`; read-only address books refuse with `addressBookReadOnly`. Details in [providers.md](providers.md#carddav-address-books), the vCard handling in [providers.md](providers.md#vcard).
- **Address suggestions** (`search`): every word of the query must start a word of the name (FN, else N), nickname, organization or address; whole-name matches come first, then name-word matches, then address-only ones, a preferred address a little ahead. Each address of a contact is its own suggestion. `contactsFor(account)` (`src/app/caldav.ts`) decides whose address books an account searches: its own server's if it has one, else every calendar-only server's (merged, each address once). An address book that can't be read doesn't keep the others from answering. The IMAP provider has `contacts` and `recentToo`, so `useAddressSuggestions` shows the address book's matches first and then people from recent mail who aren't among them; without an address book, recent mail only.

Contacts are kept in memory only.

## Testing

- `src/test/davServer.ts`: `fakeDavServer()`, an in-memory CalDAV server behind a fake bridge: calendars, objects with ETags, change lists (or ETags only), conditional writes, scheduling on or off, and the setup calls. `intercept` answers chosen requests differently (errors, broken answers). `icsEvent()` makes simple objects.
- `src/providers/caldav/CaldavCalendarProvider.test.ts`: calendars, expansion, following changes made elsewhere (both sync ways), create/change/delete with undo, scopes, splits that fail halfway, conflicts, guests in each notice mode, mails about one occurrence, mails that can't be sent, invitations from mail (also to one date of a series), answers by a scheduling server, guests' answers (whose, for which occurrence, older ones).
- `src/providers/caldav/store.test.ts`: following changes when things go wrong: failed downloads, a busy server, refused tokens, unreadable and cut-off answers.
- `src/providers/ical/icalendar.test.ts`: writing and reading back, time zones across daylight saving, overrides, EXDATE, moving a series, guests and answers.
- `src/providers/caldav/contacts.test.ts`: reading vCards (3.0, 4.0, grouped and preferred addresses, no FN), the search order, address books found and followed, servers checked once.
- `src/providers/caldav/CardDavContactsProvider.test.ts` and `src/providers/vcard/vcard.test.ts`: the contacts against `fakeDavServer({ addressBooks, readOnlyBooks })` (writes and their conditions, conflicts, read-only books, exact undo, imports), and reading and changing vCards.
- `src/ui/caldav.test.tsx`: contact suggestions before recent mail, the calendar step after the wizard (for the very first account too), **Set up calendar**, the questions before the password goes to another domain or unencrypted, answering an IMAP invitation (event saved, REPLY sent over SMTP), guests' answers, calendar-only servers (wrong password, added, removed), web app note. `renderApp({ imap, caldav })` wires them.
- `src-tauri/src/caldav/tests.rs`: host checks, where the login may go, the login header, redirects, discovery order and without the login, the setup walk against a local mock server, pinning.
- Live: a Radicale container (no scheduling) and a scheduling server (Baïkal) with the desktop app, Dovecot and Mailpit for the iMIP mails.

## Limits

- Desktop and Android apps only. Android has no DNS lookups, so SRV records aren't used there.
- Tasks (VTODO), creating or sharing calendars or address books, and free/busy lookups aren't part of it.
- Every calendar is downloaded once per run (then only changes): very large calendars take a moment the first time.
- One trusted certificate per server.
