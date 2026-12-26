# Providers

A provider is an adapter that translates between one service's API and the [domain model](domain-model.md): Gmail through its REST API, Exchange Online and Outlook.com through Microsoft Graph, Google and Microsoft calendars, iCal subscriptions, Google and Outlook contacts and CardDAV address books, and an in-memory fake for tests and the demo. Everything above the providers (data layer, state, UI) only sees the contracts in `src/core`, `src/auth/types.ts` and `src/accounts/types.ts`; concrete providers are wired up in `src/app`, and ESLint keeps `src/ui`, `src/data`, `src/state`, `src/keyboard` and `src/compose` from importing `src/providers` or the concrete auth sessions in `src/auth/google`, `src/auth/microsoft` and `src/auth/native` (`eslint.config.js`). This document describes the contracts, each adapter, and how to add a new one.

- [The contracts](#the-contracts)
- [Gmail](#gmail)
- [Microsoft Graph](#microsoft-graph)
- [Calendars](#calendars)
- [Contacts](#contacts)
- [Fake provider and demo data](#fake-provider-and-demo-data)
- [Adding a provider](#adding-a-provider)

How requests flow from a click to a provider is described in [architecture.md](architecture.md), testing against mock servers in [testing.md](testing.md), and the desktop app's native sign-in and networking in [desktop-app.md](desktop-app.md). Setting up the Google and Microsoft OAuth clients is covered in the README: [Setting up Google sign-in](../README.md#setting-up-google-sign-in) and [Setting up Microsoft sign-in](../README.md#setting-up-microsoft-sign-in).

## The contracts

### `MailProvider`

`MailProvider` (`src/core/provider.ts`) is one account's mail. Its rules, from the interface's documentation:

- It translates between the provider's API and the domain model, and does **no caching** (that is the data layer's job, `src/data`) and **never opens UI**.
- Every method rejects with a `MailError` on failure (see [Errors](domain-model.md#errors)), except when `signal` aborts, which rejects with the abort reason.
- Ids and cursors it hands out are opaque; callers pass them back unchanged.
- Results are plain, JSON-serializable data (the cache persists some of them to sessionStorage).
- Transient failures are retried inside the provider's HTTP client. The query client deliberately doesn't retry (`retry: false` in `src/data/queryClient.ts`), so retries don't multiply against the provider's quota.

| Group              | Methods                                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What it can do     | `capabilities` (see [Capabilities](domain-model.md#capabilities))                                                                                        |
| Reading            | `listMailboxes`, `listMessages`, `listThreads`, `getThread`, `getMessage`, `getAttachment`, `getRawMessage`                                              |
| Changing mail      | `archive`, `unarchive`, `setFlags`, `move`, `setLabels`, `trash`, `untrash`, `reportSpam`, `notSpam`, `deleteForever`, `emptyMailbox`, `markAllRead`     |
| Writing            | `saveDraft`, `draftIdOf`, `getDraft`, `deleteDraft`, `sendDraft`, `scheduleDraft`, `unscheduleDraft`, `searchContacts`                                   |
| Live updates       | `changesSince`                                                                                                                                           |
| Managing mailboxes | `createMailbox`, `updateMailbox`, `deleteMailbox`                                                                                                        |
| Other              | `oneClickUnsubscribe`, `listSenders`, `saveSenders`, `catchAllDomains`, `updateSignature`, `sendCalendarMail` (iMIP, for CalDAV servers that don't send) |

Lists take a `ListMessagesQuery` and return one `Page`:

```ts
export interface ListMessagesQuery {
  readonly mailboxId: MailboxId;
  /** Only messages that match, in the provider's search syntax. */
  readonly search?: string;
  /** Date order; defaults to `"newest"`. */
  readonly order?: MessageOrder;
  readonly cursor?: Cursor;
  readonly limit: number;
}

listMessages(query: ListMessagesQuery, signal?: AbortSignal): Promise<Page<MessageSummary>>;
listThreads(query: ListMessagesQuery, signal?: AbortSignal): Promise<Page<ThreadSummary>>;
```

Searching "everywhere" means searching the mailbox with role `all`. The change-writing methods take message ids and resolve to a `MutationResult`; their effect must match what `planChanges` predicts (`src/data/optimistic.ts`, see [Intents](domain-model.md#intents)), otherwise the optimistic update and the provider's truth disagree until the next reload.

Live updates use one call:

```ts
changesSince(token: SyncToken | undefined, signal?: AbortSignal): Promise<ChangeSet>;

export interface ChangeSet {
  readonly token: SyncToken;
  /** Too many changes, or the token was too old: reload everything instead. */
  readonly reset: boolean;
  readonly changes: readonly MailChange[];
}
```

Without a token it returns just a starting token. Each `MailChange` is `added` or `updated` (with the new summary) or `removed` (with the id), and includes the app's own writes. `src/data/sync.ts` keeps the tokens in memory, applies the changes to cached lists and invalidates the account's cache on `reset`.

### `CalendarProvider`

`CalendarProvider` (`src/core/calendar.ts`) is the calendars of one source: an account, or an iCal subscription. The same rules apply (no caching, `MailError` on failure), with one exception: `requestAccess()` opens UI (a consent popup) and must be called from a click.

| Member                                                     | Meaning                                                                                                                                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canRespond`, `canEdit`                                    | Invitations can be answered; events can be created, changed and deleted                                                                                                                      |
| `guestNotices`                                             | `ask` (guests hear about changes only when `WriteOptions.notify` is set) or `always`                                                                                                         |
| `maxReminders`                                             | How many reminders an event can have (0: none can be set)                                                                                                                                    |
| `reminderSync?`                                            | The provider keeps reminders and their snoozes itself: `list`, `dismiss`, `snooze`                                                                                                           |
| `showAsOptions`, `listColors`                              | What an event's time can show as; the colours (or categories) events can have                                                                                                                |
| `attachments?`                                             | Files of events: limits, `list`, `load`, and access where they need their own (Drive)                                                                                                        |
| `access`, `requestAccess`, `subscribe`                     | Calendar access (`granted` or `missing`), asking for it, and change notifications                                                                                                            |
| `listCalendars`, `listEvents`                              | Calendars, and occurrences in a `DateRange` with repeating events expanded                                                                                                                   |
| `respond`, `findInvitation`                                | Answering an invitation; the event an invitation mail is about (by UID)                                                                                                                      |
| `loadForEdit`, `createEvent`, `updateEvent`, `deleteEvent` | Editing; every write resolves to an `EventChange` with an `undo`; `WriteOptions.onUnsent` hears about mails that couldn't be sent although the change was saved, `onFileProblem` about files |

The calendar model itself is described in [Calendar model](domain-model.md#calendar-model).

### `FilterProvider`

`FilterProvider` (`src/core/filters.ts`) is an account's filters and automatic reply, kept on the server: Gmail filters, Outlook inbox rules or the Sieve script of a mail server. Same rules again: no caching, `MailError` on failure.

| Member                                                | Meaning                                                                                                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load`                                                | A `FilterSetup`: the filters in server order, the automatic reply, the `FilterCapabilities`, Gmail's verified forwarding addresses, and `readOnly` |
| `autoReply`                                           | Only the automatic reply, for the notice above the list (`undefined` when finding it would mean looking for a Sieve server)                        |
| `create`, `update`, `setEnabled`, `reorder`, `remove` | Changing filters; `update` keeps what action0 doesn't show and may return a new id (Gmail)                                                         |
| `setAutoReply`                                        | Saving the automatic reply                                                                                                                         |
| `searchOf`                                            | The account's search for mail matching the conditions, for "Also apply to matching messages"                                                       |
| `filterServer?`                                       | Choosing the filter server (Sieve only): the one in use, or "Use another server"                                                                   |

A filter is a `FilterSpec` (name, on/off, `FilterConditions`, `FilterActions`) plus its id, `more` (it has parts action0 doesn't show; editing keeps them) and `custom` (Sieve code action0 can't read: on/off and delete only). `FilterCapabilities` say which conditions and actions the editor offers, in the provider's words: Gmail skips the Inbox and applies labels, Outlook and Sieve move to a folder.

### `ContactsProvider`

`ContactsProvider` (`src/core/contacts.ts`) is the contacts of one source: an account (Google Contacts, Outlook contacts, a mail server's CardDAV address books) or a calendar-only CardDAV server. Like the others it rejects with `MailError`, and it caches nothing between calls: what `load` returned comes back to it on the next `load`, which is how it applies its sync tokens without keeping a copy. `requestAccess()` opens a consent popup and must be called from a click.

| Member                                           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capabilities`                                   | What a contact can hold (`ContactCapabilities`: kinds and limits, groups, Other contacts); see [the domain model](domain-model.md#what-a-source-can-hold)                                                                                                                                                                                                                                                                              |
| `setup?`, `access`, `requestAccess`, `subscribe` | Access (`granted`, `readOnly`, `missing`), asking for it (`consent`), or the calendar server dialog (`server`: `requestAccess` rejects), and change notifications                                                                                                                                                                                                                                                                      |
| `load(previous)`                                 | A `ContactSnapshot`: address books, groups, contacts, Other contacts, and an opaque `token`. With the last snapshot, only the changes since are fetched where the provider can                                                                                                                                                                                                                                                         |
| `create`, `createMany`                           | New contacts (`NewContact`: fields, a picture, and for imports the vCard itself). A picture that can't be stored doesn't undo the contact: the write says so in `photoError`. `createMany` uses batches where the provider has them and returns a result per contact: its write, or why it failed; when its signal aborts, it finishes what's under way and returns fewer                                                              |
| `update(contact, fields)`                        | Changes only what differs from `contact`, the version shown; `contactChanged` when it was changed elsewhere since it was read                                                                                                                                                                                                                                                                                                          |
| `mergeInto(keep, others, fields)`                | `update`, plus what the others have that action0 doesn't show (one-value fields only where `keep` has none) and a picture if `keep` has none (`photoError` if that fails). The others are only read; the data layer deletes them afterwards                                                                                                                                                                                            |
| `remove(contacts)`                               | Deletes; the `ContactRemoval`'s `undo` creates them again, exactly where the provider can (CardDAV), else as new contacts with the same fields, groups and picture. It rejects only when none could be deleted; else `failed` lists the ones that are still there. A contact that can't be read whole first isn't deleted. The undo says how many pictures are lost, and called again after a failure it goes on with the missing ones |
| `createGroup`, `addOther?`                       | A new group; adding one of Google's Other contacts to the contacts                                                                                                                                                                                                                                                                                                                                                                     |
| `renameGroup?`, `setGroupColor?`, `deleteGroup`  | Renaming (`renameGroups`) and recolouring (`groupColors`) a group, and deleting it while its contacts stay; each returns an undo (`GroupWrite`, `GroupRemoval`). vCard categories report progress, since every card with one is rewritten                                                                                                                                                                                              |
| `setPhoto(contact, photo \| null)`               | A new picture, or none (`photos.change`, `photos.remove`); the undo puts the previous one back                                                                                                                                                                                                                                                                                                                                         |
| `photo`, `rawCard?`                              | A contact's picture as a Blob; a CardDAV contact's card as the server keeps it (for exporting it unchanged)                                                                                                                                                                                                                                                                                                                            |

Every write resolves to a `ContactWrite`: the contact as it is now, and an `undo` that puts things back (deletes what was created, writes the previous fields back). The data layer patches its cache around these and keeps the undo for the toast ([architecture.md](architecture.md#contacts)).

### `AuthSession`

`AuthSession` (`src/auth/types.ts`) is the credentials of one account. Providers only call `getAccessToken()` and, on HTTP 401, `markExpired()`. Both HTTP clients go through `withToken()` (`src/providers/withToken.ts`): a 401 asks the session once for another token, naming the refused one, and repeats the request; only a second 401 marks the session expired.

```ts
export type AuthStatus = "signed-in" | "expired" | "signed-out";

export interface AuthSession {
  readonly status: AuthStatus;
  /** Expiry of the current access token (epoch ms); undefined for sessions that renew silently. */
  readonly expiresAt: number | undefined;
  /**
   * Never opens UI: rejects with `MailError("auth-required")` if interaction is needed.
   * `rejected`: a token the provider just refused; never handed out again.
   */
  getAccessToken(rejected?: string): Promise<string>;
  /** What signing in again takes: the browser (default) or a password the UI asks for. */
  readonly reauth?: "browser" | "password";
  /** Interactive (re-)authentication, from a user gesture. */
  signIn(options?: {
    readonly askAgain?: boolean;
    readonly password?: string;
  }): Promise<void>;
  signOut(): Promise<void>;
  /** Called by the HTTP layer when the provider rejects the token (HTTP 401). */
  markExpired(): void;
  readonly subscribe: (listener: () => void) => () => void;
}
```

A `ScopedSession` adds permissions that are asked for only when needed (calendar access, editing Google contacts, Outlook contacts), so mail works without them: `hasScopes(scopes)`, `requestScopes(scopes)` (opens UI) and `subscribe`. The implementations:

| Session                | File                                         | Used for                                                                                                                                                                           |
| ---------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GoogleAuthSession`    | `src/auth/google/GoogleAuthSession.ts`       | Gmail in the browser: Google Identity Services token model, one-hour tokens, no refresh token; refreshed on the next click or key near expiry (`src/auth/refreshOnInteraction.ts`) |
| `MicrosoftAuthSession` | `src/auth/microsoft/MicrosoftAuthSession.ts` | Microsoft in the browser: MSAL.js (loaded on first use), renews silently; `tokenFor(scopes, reason)` gets calendar and contacts tokens                                             |
| `NativeAuthSession`    | `src/auth/native/NativeAuthSession.ts`       | Both, in the desktop app: the native side signs in through the system browser and keeps the refresh token                                                                          |
| `ImapSession`          | `src/providers/imap/ImapSession.ts`          | IMAP/SMTP accounts in the apps: the native side keeps the password or Yahoo/AOL sign-in and logs in itself; `reauth: "password"` makes the Reconnect bar ask for a new password    |
| `StaticAuthSession`    | `src/auth/staticSession.ts`                  | The demo accounts, tests, and single calls with a freshly obtained token                                                                                                           |

The Google and Microsoft sessions and the native one also implement `ScopedSession`. Token storage and the desktop vault are covered in [security.md](security.md) and [desktop-app.md](desktop-app.md).

### `ProviderModule` and `AccountHandle`

A `ProviderModule` (`src/accounts/types.ts`) is everything the app needs to know about one kind of provider:

```ts
export interface ProviderModule {
  readonly type: ProviderType;
  readonly label: string;
  /** Loads what connect() needs, so it can open its popup inside the click. */
  readonly prepare?: () => Promise<void>;
  /** Adds a new account interactively, from a user gesture (`input`: a mail server account's setup). */
  connect(input?: unknown): Promise<{ account: Account; auth: AuthSession }>;
  /** Recreates the session of a known account without user interaction. */
  restore(account: Account): AuthSession;
  createProvider(account: Account, auth: AuthSession): MailProvider;
  readonly createCalendar?: (
    account: Account,
    auth: AuthSession,
  ) => CalendarProvider;
  readonly createFilters?: (
    account: Account,
    auth: AuthSession,
  ) => FilterProvider;
  readonly createContacts?: (
    account: Account,
    auth: AuthSession,
  ) => ContactsProvider;
}

export interface AccountHandle {
  readonly account: Account;
  readonly auth: AuthSession;
  readonly provider: MailProvider;
  readonly calendar?: CalendarProvider;
  readonly filters?: FilterProvider;
  readonly contacts?: ContactsProvider;
}
```

A `ProviderSetup` (same file) lets the user configure a provider at runtime, such as Google's OAuth client ID in the Add account wizard; a value from the build (`.env.local`) takes precedence over one entered in the browser.

### The registry

`AccountRegistry` (`src/accounts/AccountRegistry.ts`) holds the connected accounts, one `AccountHandle` each. It is framework-agnostic; React reads it through `useSyncExternalStore` (`src/accounts/context.ts`).

- `restore()` recreates the accounts persisted in localStorage. Accounts whose module isn't registered (for example, no Google client ID yet) stay _dormant_: still persisted, not loaded.
- `registerModule(module)` adds or replaces a module at runtime (after the user entered a client ID) and wakes its dormant accounts.
- `add(type, input?)` connects a new account through the module, from a user gesture; `input` is what the user entered for it (the IMAP wizard's settings and password). Re-adding a known account replaces its session.
- `addKnown(account)` adds an account whose session the module can restore without signing in (the second demo account).
- `remove(id)` forgets the account, calls `onRemove` (the composition root drops its cached data) and signs out.
- `adoptStored()` takes over the stored list after another tab changed it ([architecture.md](architecture.md#several-tabs)).
- `list()`, `get(id)`, `availableModules()` and `subscribe(listener)` read it.

For each account, `handleOf` calls the module's `createProvider` and, if present, `createCalendar`, `createFilters` and `createContacts`.

## Gmail

| File                                                        | Contents                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `src/providers/gmail/GmailProvider.ts`                      | `MailProvider` for Gmail                                                         |
| `src/providers/gmail/http.ts`                               | `GmailHttp`, the HTTP client (also used for the People, Calendar and Drive APIs) |
| `src/providers/gmail/labels.ts`                             | Labels to mailboxes, label colours                                               |
| `src/providers/gmail/mappers.ts`, `mime.ts`, `addresses.ts` | Messages to summaries and full messages, MIME tree parsing, address headers      |
| `src/providers/gmail/calendar.ts`                           | `GoogleCalendarProvider` (see [Calendars](#calendars))                           |
| `src/providers/gmail/drive.ts`                              | `GoogleDrive`: the files of calendar events                                      |
| `src/providers/gmail/contacts.ts`                           | `GoogleContactsProvider` (see [Contacts](#contacts))                             |
| `src/providers/gmail/module.ts`                             | The `ProviderModule`: scopes, sign-in, wiring                                    |
| `src/providers/gmail/types.ts`                              | The shapes of Google's API answers that the adapter reads                        |
| `src/providers/mime/buildMessage.ts`                        | Builds outgoing MIME messages                                                    |

### Module and scopes

`createGmailModule` (`src/providers/gmail/module.ts`) asks for the full-access scope `https://mail.google.com/` (`GMAIL_SCOPE`; needed for permanent deletion), the optional contacts scopes (`CONTACTS_SCOPES`, read only) and `gmail.settings.basic` (`SETTINGS_SCOPE`, for signatures), and on demand the calendar scopes, the contacts write scope (`CONTACTS_WRITE_SCOPE`) and Drive (`DRIVE_SCOPE`). New accounts are asked for calendar access while connecting. A token response doesn't say whose token it is, so `connect` asks Gmail's `profile` endpoint for the address and builds the account id `gmail:<lowercased address>`. In the desktop app the module signs in natively instead (`nativeSignIn`) and asks for every scope at once except the contacts write scope and Drive, which `requestScopes` asks for later with a new sign-in; requests go through the native `fetch`.

### HTTP client

`GmailHttp` (`src/providers/gmail/http.ts`) is a thin, typed client:

- Adds the bearer token from the `AuthSession` to every request.
- Limits concurrency per account (10 requests in flight by default), because Gmail enforces per-user quotas.
- Retries up to 3 attempts: network errors, HTTP 429, 5xx, and 403s whose reason is `rateLimitExceeded` or `userRateLimitExceeded`, with exponential backoff (500 ms doubling, plus jitter) or the `Retry-After` header. Uploads that create something (a new draft, sending) pass `retry: false` and are then not repeated after a network error or 5xx, because the first attempt may have succeeded; 429 is always repeated (it means "not processed"). `post` is only used for requests that are safe to repeat (new calendar events carry their own id for that reason).
- Translates failures: a 401 that stays after a new token calls `auth.markExpired()` and rejects as `auth-required` (`tokenRejected`), 404 as `not-found`, rate limits that ran out as `rate-limited`, no response as `network` (`unreachable`), anything else as `provider` with Google's message.
- `upload` sends a raw RFC 5322 message with JSON metadata: as one `multipart/related` request, or for messages over 5 MiB (`RESUMABLE_UPLOAD_BYTES`) as a resumable upload session. If the session URL can't be read (CORS), it falls back to the single request.

### Labels

`listMailboxes` calls `labels.list`, then `labels.get` for every label it shows (only that one returns counts), and maps them with `mapLabels` (`src/providers/gmail/labels.ts`): system mailboxes first (Inbox, Starred, Important, Sent, Drafts, All Mail, Spam, Trash), then the "Categories" group with Gmail's inbox categories, then user labels as an alphabetical tree. The mapping of each label is listed in [Mailboxes](domain-model.md#how-the-providers-map-onto-it).

- `UNREAD` and `STARRED` become the `seen` and `flagged` flags and never appear in `mailboxIds`; `CHAT` is ignored (`isMembershipLabel`).
- Gmail has no label for All Mail; the adapter invents `ALL_MAIL`, the group node `CATEGORIES`, and `synthetic:<path>` for parents that a nested name implies but that don't exist as labels. Writes reject these invented ids as `notALabel`, except that a synthetic node can be a parent when creating or moving a label.
- `hidden` follows `labelListVisibility` (`labelHide`, or `labelShowIfUnread` with no unread mail).
- Label colours must be one of the pairs Gmail's API accepts (`GMAIL_LABEL_COLORS`).

Gmail stores only label paths ("Work/Clients"). `createMailbox` builds the path from the parent's path and the leaf name (which may not contain "/"); `updateMailbox` replaces the label as a whole (`labels.update`, which is how a colour is removed) and renames every label below it when the path changes; `deleteMailbox` refuses system labels (`systemMailbox`).

### Lists and search

`listMessages` calls `messages.list` and then `messages.get` with `format=metadata` and the headers a row needs (`SUMMARY_HEADERS`) for each id; `listThreads` does the same with `threads.list` and `threads.get`. Items deleted between the list and the get are skipped rather than failing the page. The filter (`listFilter`):

- `labelIds` is the mailbox id, except for All Mail, which lists without a label (Gmail then leaves out Spam and Trash).
- `includeSpamTrash` is set only when listing Spam or Trash.
- `q` is the search text, so Gmail's search operators (`from:`, `has:attachment`, …) work. Searching everywhere is a search in All Mail.

Gmail only lists newest first. For **oldest first**, `#listOldest` lists every matching id (500 per request, ids only), reverses them and pages through that snapshot, loading the summaries of one page at a time. The cursor is `<snapshot uuid>:<offset>`; the last 5 snapshots stay in memory, and a cursor whose snapshot is gone (after a reload) lists again.

### Messages and MIME

`getMessage` and `getThread` fetch `format=full` and map it with `toMessage` (`src/providers/gmail/mappers.ts`). `parsePayload` (`src/providers/gmail/mime.ts`) walks the MIME tree:

- In `multipart/alternative`, the richest variant wins (HTML over text); in `multipart/related`, the first part is the body.
- Otherwise text parts belong together, in their order (text after an attachment, a mailing list's footer). If one of them is HTML, plain ones are escaped into it, and `text` is only set if every part has a plain version.
- Parts with a filename or `Content-Disposition: attachment`, and non-text leaves with a `Content-ID`, an attachment id or an image, application or message type, become attachments and keep their `contentId`; which of them the text shows says `src/core/attachments.ts`.
- Text is decoded with the charset of its part; RFC 2047 encoded words in headers are decoded as a safety net.
- Gmail moves large text bodies (and calendar parts) out of the message; `#hydrateLargeTextParts` fetches them back in.
- Small parts that Gmail inlined have no attachment id; they get `part:<partId>`, which `getAttachment` resolves from the full message.

`getRawMessage` ("Show original") fetches `format=raw` and decodes the base64url bytes.

`toMessage` also reads `List-Unsubscribe` (`src/core/unsubscribe.ts`), the invitation in a `text/calendar` part (`parseInvitation`), and `Message-ID` and `References`. In list rows, `hasAttachments` is a guess (a top-level `multipart/mixed`), because the metadata format has no parts; snippets have their HTML entities decoded, and `receivedAt` comes from `internalDate`.

### Changing mail

All label changes go through `messages.batchModify` in chunks of 1000 ids; message ids never change.

| Intent                  | Gmail call                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `archive` / `unarchive` | Remove / add `INBOX`                                                                                                                                                                             |
| `set-flags`             | `seen` removes or adds `UNREAD`, `flagged` adds or removes `STARRED`                                                                                                                             |
| `move`                  | Add `to`; remove `from` unless it is a view (All Mail, Starred), so moving out of Starred never unstars. Sent and Drafts can't be taken off a message, so out of them the UI only adds the label |
| `set-labels`            | Add and remove the labels                                                                                                                                                                        |
| `trash` / `untrash`     | `messages.trash` / `messages.untrash` per message (Gmail has no batch variant), within the concurrency limit                                                                                     |
| `report-spam`           | Add `SPAM`, remove `INBOX`                                                                                                                                                                       |
| `not-spam`              | Add `INBOX`, remove `SPAM`                                                                                                                                                                       |
| `delete-forever`        | `messages.batchDelete` in chunks of 1000 (needs the full-access scope)                                                                                                                           |

`emptyMailbox` accepts only Spam and Trash (`onlyTrashSpam`): it lists every id there and deletes them.

Creating a label isn't repeated after a network error (`retry: false`): the first attempt may have worked, and the second would fail with "exists already".

`markAllRead` lists the mailbox's unread messages (its list filter plus `is:unread`) and marks them read in chunks of 1000; it returns their ids, so Undo marks exactly those unread again. The Categories group and other synthetic mailboxes are refused.

### Drafts and sending

Outgoing mail is a raw MIME message built by `buildMessage` (`src/providers/mime/buildMessage.ts`): 7-bit clean with CRLF line endings, `multipart/alternative` (text and HTML, quoted-printable UTF-8), wrapped in `multipart/related` for inline images and `multipart/mixed` for files; an attached mail (`message/rfc822`) goes as it is, since it must not be encoded, or as an `.eml` file if it isn't plain ASCII with short lines; headers use RFC 2047 encoded words and file names RFC 2231. Without a From header Gmail uses the account's default address. Attachments that are parts of other messages are downloaded first (`#bytesOf`).

- `saveDraft` creates a draft with `POST drafts` (not retried: a lost answer would leave a duplicate) or replaces one with `PUT drafts/{id}` (retried). The `threadId` from `DraftInput.threading` files a reply into its conversation. Each save gives the draft's message a new id.
- `sendDraft` uploads the final content and sends it in one request (`POST drafts/send`, not retried).
- `draftIdOf` pages through `drafts.list` to find the draft behind a message of the Drafts mailbox; `getDraft` turns it back into a `Draft`, including its `In-Reply-To`.
- Send later (`scheduling: "drafts"`): Gmail's API can't schedule, so `scheduleDraft` saves the draft with the marker header `X-Action0-Send-At: <time>; by=<device>` (`src/core/schedule.ts`) and action0 sends it when it's due; `unscheduleDraft` saves it again without. Only saves write the marker; `sendDraft` builds the mail without it. The marker is one of the summary headers, so rows of drafts carry `sendAt` and `scheduledBy`. The Scheduled view (`ACTION0_SCHEDULED`, after Drafts) lists every draft (Gmail can't search for the header) and reads the headers of drafts it hasn't seen yet: a saved draft is a new message, so `#markers` remembers per message id whether it's scheduled.
- Snooze (`snooze: true`): Gmail's own snooze isn't in the API, so action0 uses labels. `snooze` adds the visible label "Snoozed (action0)" (role `snoozed`; Gmail reserves "Snoozed") and a hidden one per return time below it ("Snoozed (action0)/2026-11-03T07:00Z"), and takes off `INBOX`; time labels that end up empty are deleted. `unsnooze` removes both and adds `to`; with `back` also `UNREAD` and the hidden "Snoozed (action0)/Back". The hidden `backFromSnooze` view lists `INBOX` + Back. `listMailboxes` remembers the snooze labels' ids (`#snoozeLabels`), so summaries get `snoozedUntil` and `backFromSnooze` from their label ids without another request; the Snoozed list is read in full and sorted by return time.

### Live updates

`changesSince` uses Gmail's history API. The token is a `historyId`; without one, the provider returns the current `historyId` from `profile`. It reads `history.list` (`messageAdded`, `messageDeleted`, `labelAdded`, `labelRemoved`, 500 per page), re-reads the touched messages' summaries, and reports `added`, `updated` and `removed` (also for messages that vanished before they could be read). When the history is too old (404) or more than 100 messages changed, it returns a fresh token with `reset: true`.

### Contacts, senders and signatures

- `searchContacts` searches the People API's `people:searchContacts` and `otherContacts:search` together. Google asks for one empty search before real ones, so the first call warms up once. A 403 becomes `unavailable` with `peopleApiDisabled` (the API isn't enabled in the Google Cloud project) or `contactsDeclined`.
- `listSenders` lists the send-as addresses (`settings/sendAs`) that are primary or verified, the default first, with their signatures as Gmail stores them.
- `updateSignature` patches `settings/sendAs/{address}`; a 403 (the optional settings scope was declined) becomes `unavailable` with `settingsNotAllowed`.
- `editSenders` is off: Gmail manages its own addresses, so `saveSenders` rejects and `catchAllDomains` is empty. Drafts carry `Reply-To` when the composer has one.
- `oneClickUnsubscribe` is shared with Graph (`src/providers/oneClickUnsubscribe.ts`): an RFC 8058 POST with no cookies and no referrer, sent `no-cors`, so only "reached" or "unreachable" can be told apart.

## Microsoft Graph

| File                                                                                  | Contents                                                      |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `src/providers/microsoft/GraphProvider.ts`                                            | `MailProvider` for Exchange Online and Outlook.com            |
| `src/providers/microsoft/http.ts`                                                     | `GraphHttp`, with `$batch` and upload chunks                  |
| `src/providers/microsoft/folders.ts`                                                  | Folders, views and categories to mailboxes                    |
| `src/providers/microsoft/mappers.ts`                                                  | Messages, recipients, attachments, invitations                |
| `src/providers/microsoft/calendar.ts`, `recurrence.ts`, `zones.ts`, `windowsZones.ts` | `GraphCalendarProvider` (see [Calendars](#calendars))         |
| `src/providers/microsoft/contacts.ts`                                                 | `GraphContactsProvider` (see [Contacts](#contacts))           |
| `src/providers/microsoft/module.ts`                                                   | The `ProviderModule`: MSAL sign-in, personal accounts, wiring |
| `src/providers/microsoft/types.ts`                                                    | The shapes of Graph's answers that the adapter reads          |

### Module

`createMicrosoftModule` signs in with an MSAL popup (`acquireTokenPopup`) for `GRAPH_SCOPES` (`Mail.ReadWrite`, `Mail.Send`, `People.Read`, `User.Read`, `MailboxSettings.ReadWrite`, `offline_access`; `src/auth/microsoft/msal.ts`) and asks for consent to `Calendars.ReadWrite` and `Contacts.ReadWrite` in the same popup (`extraScopesToConsent`; the apps ask for them at sign-in). The account id is `microsoft:<lowercased sign-in name>`. Personal accounts (the personal tenant id, or an outlook/hotmail/live/msn address) get the lower attachment limit; a personal account with an address of its own is remembered by its tenant once signed in (`PersonalAccounts`, `a0.settings.microsoftPersonal`). Signatures, further From addresses and catch-all domains are stored in localStorage (`SenderStore`, see [IMAP's senders](#senders-and-signatures)), because Graph can't read or write Outlook's signatures or list "send as" addresses.

### HTTP client

`GraphHttp` (`src/providers/microsoft/http.ts`):

- Adds the bearer token and `Prefer: IdType="ImmutableId"` to every request (batched ones included), so message ids survive moves between folders and a sent draft keeps its id in Sent Items. Extra preferences (such as `outlook.timezone="UTC"` or `odata.maxpagesize`) are appended to the same header.
- Limits concurrency to 4 requests in flight, because Outlook throttles per mailbox.
- Retries up to 3 attempts: 429 always, 503 and 504 unless the request creates something (`retry: false`), honouring `Retry-After`, otherwise with exponential backoff.
- `batch(requests)` runs requests through `$batch`, 20 per call (`BATCH_LIMIT`). Throttled requests inside a batch are repeated after their `Retry-After`; other failures come back as results, not exceptions, so callers decide what a partial failure means (`bodiesOrThrow` in the provider throws the first).
- `get` also takes a full URL (an `@odata.nextLink` used as a cursor) and rejects anything that isn't below `https://graph.microsoft.com/v1.0/`.
- `putChunk` uploads a piece of an upload session to Microsoft's pre-authorized URL, without a token.
- Failures become `MailError`s like Gmail's (a 401 that stays after a new token marks the session expired, inside a batch too); `graphErrorCode(error)` reads Graph's own code (`ErrorItemNotFound`, …) from the cause.

### Folders, views and categories

The provider resolves Outlook's well-known folder names once, in one batch (`#wellKnownFolders`): the role folders (`inbox`, `drafts`, `sentitems`, `deleteditems`, `junkemail`, `archive`), the internal ones (`outbox`, `conversationhistory`, `syncissues`, `scheduled`, `searchfolders`) and the root `msgfolderroot`. A missing folder (an account without Archive) is fine.

`listMailboxes` loads the folder tree level by level, the children of every folder with children in one `$batch`, and maps it with `mapFolders` (`src/providers/microsoft/folders.ts`):

- Role folders come first, then the views, then the user's folders. Internal folders and everything inside them are left out. Role folders and the root's children are top-level (no `parentId`); other folders keep their parent.
- Every folder is `kind: "folder"` with counts from `unreadItemCount` and `totalItemCount`; Drafts and Sent Items are not assignable.
- Two views are added: **Flagged** (`view:flagged`, role `flagged`) and **All mail** (`view:all`, role `all`, hidden; it exists so search can cover the whole account).
- Categories (`me/outlook/masterCategories`) become labels `view:category:<name>` under a `view:categories` group, sorted by name and coloured from Outlook's 25 presets (`preset0` … `preset24`). Their unread counts come from one `$count` query per category (with `ConsistencyLevel: eventual`); their total is reported as 0. While the account lacks the permission for the category list (403), there are none.

`toMessageSummary` (`src/providers/microsoft/mappers.ts`) puts the message's `parentFolderId` first in `mailboxIds`, then its categories as `view:category:<name>`.

`getRawMessage` ("Show original") reads `me/messages/{id}/$value`, the MIME content as Exchange keeps it (in the desktop app through the native side, like every request).

### Lists, views and search

- A folder lists `me/mailFolders/{id}/messages` ordered by `receivedDateTime`, either way, a page at a time by date (`#listPage`): the cursor is `date:` with the second the last page ended in and the ids of that second already shown, and the next page asks for mail received up to then. Graph's own `@odata.nextLink` counts messages (`$skip`), so mail archived meanwhile would make the next page skip as many. A page can have a few more rows than asked for.
- A view lists `me/messages`, filtered on the server where Graph can (`flag/flagStatus eq 'flagged'`, `categories/any(…)`; Graph wants the `$orderby` property in `$filter` too, and first) and on the client by `#viewFilter`: no Deleted Items, Junk Email or internal folders, only flagged mail for Flagged, only the category's mail for a category. Because of that filter, one call for a view reads up to 5 pages until it has something to show. Views page by date too.
- Search uses `$search` with the quoted text, in the folder or (for views) in `me/messages`. Oldest-first search collects up to 1000 matches, sorts them by date and pages through a snapshot. Snapshot cursors are `snapshot:<key>:<offset>`; the last 5 stay in memory, and a cursor whose snapshot is gone collects again.

### Conversations

A conversation is Outlook's own: the message's `conversationId` is its `ThreadId`. Graph can't list conversations, so `listThreads` (newest first) walks the mailbox's messages page by page, loads the whole conversation of each message on the page in one `$batch` (`conversationId eq '…'`, up to 100 messages each, from every folder), and shows a conversation on the page that holds its newest message in that mailbox, so it appears exactly once. Search and oldest first collect and sort the conversation ids first (at most 1000 search matches, or 20,000 messages of the mailbox) and page through a snapshot; Focused and Other read the whole Inbox for that, since the newest Inbox message decides the side. `getThread` loads all messages of a conversation with bodies, their attachments' metadata and their invitations (looked up in one `$batch`). A message without a conversation id is a conversation of its own.

### Changing mail

Moves go through `POST me/messages/{id}/move` in `$batch` requests; with immutable ids the message keeps its id.

| Intent                             | Graph call                                                                                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archive`                          | Move to `archive` (`noArchiveFolder` if the account has none, not when only the message is gone)                                                      |
| `unarchive`, `untrash`, `not-spam` | Move to `inbox` (Graph doesn't say where a message was before; undo of a trash or spam moves back to the original folder through `inverseOf` instead) |
| `set-flags`                        | `PATCH` `isRead` and `flag.flagStatus`, batched                                                                                                       |
| `move`                             | Move to `to`; a view as target is refused (`notAFolder`)                                                                                              |
| `set-labels`                       | Categories only (`notACategory` otherwise): read each message's categories, then `PATCH` the whole list                                               |
| `trash`                            | Move to `deleteditems`                                                                                                                                |
| `report-spam`                      | Move to `junkemail`                                                                                                                                   |
| `delete-forever`                   | `DELETE me/messages/{id}`, batched; like Outlook's Shift+Delete, Outlook can still recover them for a while                                           |

`emptyMailbox` accepts only Deleted Items and Junk Email and deletes their messages 200 at a time; in Deleted Items the folders go for good too, with everything in them, and the result says how many (`folders`). The question before it names them (`confirmEmpty` in `src/ui/actions/`).

`markAllRead` lists the unread messages (`isRead eq false`) of the folder, or of a view by its filter (Flagged, a category), then sets `isRead` on them like `setFlags`, and returns their ids for Undo. The Categories group itself is refused.

### Folder and category management

- `createMailbox` creates a folder (in the root or a parent folder) or, with `kind: "label"`, a category with an Outlook colour. Name clashes become `folderExists` or `categoryExists`.
- `updateMailbox` renames (`PATCH displayName`) and moves (`POST …/move`) folders; moving a folder into itself is `folderInsideItself`. For a category it only changes the colour: renaming is `categoryRename`, since Outlook can't.
- `deleteMailbox` moves a folder with its mail to Deleted Items, like Outlook, and deletes it for good only when it is already there. A deleted category leaves the list; mail keeps the name. Well-known folders can't be changed (`systemMailbox`).

### Drafts and upload sessions

A Graph draft is a message: `DraftId` and the draft's `MessageId` are the same immutable id, and sending keeps it.

- `saveDraft` creates a new draft with `POST me/messages`, or, when `threading.inReplyTo` names a message in the mailbox (found by `internetMessageId`), with `createReply` on it (or `createForward` when `threading.forward` is set, so Outlook records a forward, not a reply), so the conversation and threading headers are Outlook's; the content is then replaced. A forward reuses the attachments Outlook copies from the original (matched by name and size) instead of uploading them again. Existing drafts are updated with `PATCH`. The fields are subject, HTML body and recipients; there is no From field (Graph can't list send-as addresses).
- `#syncAttachments` then makes the draft's attachments match: it deletes the ones no longer wanted and uploads the missing ones. Attachments action0 can't show (`referenceAttachment`, links to OneDrive files) stay as they are. Files up to 3 MiB go up in one request as base64 (`SMALL_ATTACHMENT_BYTES`); bigger ones through an upload session in chunks of 3.75 MiB (`UPLOAD_CHUNK_BYTES`, a multiple of 320 KiB as Graph requires). The provider remembers which local attachment became which server attachment, so later saves don't upload them again; upload sessions don't return the new id, so it is matched by name. A network failure at the first chunk means the upload server can't be reached from here (`attachmentUploadBlocked`: files of up to 3 MB still work); one at a later chunk means the connection dropped (`attachmentUploadInterrupted`), and the draft's next save tries again.
- `sendDraft` saves the final content and posts `…/send` (not retried).
- `getDraft` turns a draft back into a `Draft`; a plain-text body becomes HTML.
- Send later: work and school accounts (`scheduling: "held"`) set MAPI's deferred send time (`SystemTime 0x3FEF`, PidTagDeferredSendTime) on the saved draft and send it; Exchange holds it in the Outbox until then and sends it with action0 closed. The Scheduled view (`view:scheduled`) lists the Outbox with that property expanded. A held mail can't be changed or moved, so `unscheduleDraft` saves its content as a new draft (a reply through `createReply` again) and deletes the held one, which takes it off the queue. Whether Exchange holds mail for personal accounts isn't known, so those (`scheduling: "drafts"`) keep the time in an extended property of action0's own (`String {8a3b7c2e-…} Name action0SendAt`, never a header), which every save writes (empty for none); the view lists Drafts with it expanded. `sendDraft` cuts it down to the time (without the device id) and sends the draft like that, so a mail that isn't sent after all stays scheduled.
- Snooze (`snooze: true`): mail moves into a top-level folder "Snoozed (action0)" (made on first use, role `snoozed` by its name), and an extended property of action0's own (`String {8a3b7c2e-5d41-4f0a-9b6e-a0c1d2e3f405} Name action0Snooze`) holds the return time, then `back` when it comes back (unread, into the Inbox), then nothing once it's opened. Lists ask for it with `$expand` (`SNOOZE_EXPAND`); the Snoozed folder is listed in full and sorted by return time; the hidden `backFromSnooze` view filters the Inbox on the property being `back`. Mail that comes back is marked first and moved second.
- Focused Inbox (`focusedInbox: true`): summaries carry `focus` from `inferenceClassification` (in `SUMMARY_SELECT`). `listMailboxes` adds the Inbox's hidden views `view:focused` and `view:other` (`focusViewsOf`), counting Other with two `$count` requests in one `$batch` (all of it, and the unread) and Focused as the Inbox minus Other. Both views list `me/mailFolders/inbox/messages` filtered on the classification (after `receivedDateTime`, as Graph wants); in conversation view a conversation shows where its newest Inbox message is. `setFocus` PATCHes `inferenceClassification` per message in `$batch` (which also trains Outlook). Sender rules are `me/inferenceClassification/overrides`: a POST sets or replaces one for an address, removing one looks up its id first; a rule only sorts mail that arrives later, so "Always move" moves the sender's Inbox mail itself (`senderMail` in `src/data/focusRules.ts`).

### Live updates

`changesSince` follows every folder with Graph's delta queries. The token is the provider's own JSON (still opaque to callers): when the newest message seen so far was created (by Outlook's clock, not this computer's), the ids of messages created in the ten minutes before that, one delta link per tracked folder, and a delta link for the folder tree. Each folder's delta covers mail received in the last 30 days (`DELTA_WINDOW_DAYS`).

One poll sends all delta links in one `$batch`. New or deleted folders in the tree (or a folder whose delta link is gone: 404 or 410) make the provider re-list the folders, start tracking new ones and drop vanished ones. The touched messages are re-read in a batch; a message counts as `added` if it was created after the newest one seen so far, or up to ten minutes before it without being known yet (Outlook's lists can lag), and as `removed` if it can't be found any more. More than 100 changes, or a token it can't read, give a fresh token with `reset: true`.

### Contacts, senders and invitations

- `searchContacts` searches `me/people` (people you correspond with); a 403 or 400 becomes `unavailable` (`peopleUnavailable`).
- `listSenders` returns the account's own address (`me`, asked once) and the ones the user added, with the signatures stored in this browser (`SenderStore`); `saveSenders`, `catchAllDomains` and `updateSignature` keep theirs there too (`signatureStore` is `browser`, `editSenders` is on).
- Drafts carry `from` (the chosen address) and `replyTo`. Outlook decides whether the account may send as that address when sending: `ErrorSendAsDenied` becomes a `sendAsDenied` error that names the address.
- Outlook's invitations, cancellations and answers are event messages: `getMessage` and `getThread` read the event's `iCalUId` and maps `meetingMessageType` to the invitation's `method` (`toInvitation`). A failed lookup just leaves the invitation out.

## IMAP and SMTP

`src/providers/imap/` serves "Other mail server" accounts, in the desktop and Android apps only: a browser can't open IMAP or SMTP connections. The native side (`src-tauri/src/imap/`, see [desktop-app.md](desktop-app.md#imap-and-smtp)) keeps the connections, the password or Yahoo/AOL sign-in and the server settings, speaks IMAP and SMTP, and parses mail; the TypeScript side turns that into the mailbox model. The developer overview is [imap.md](imap.md).

### Bridge and module

`bridge.ts` is the contract with the native side: the `imap_call` operations and their JSON (folders, list, threads, thread, message, flags, move, delete, empty, markAllRead, folder management, changes), raw bytes for messages and parts, `append` and `send`. Adding accounts uses the provider-neutral shapes of `src/accounts/mailServer.ts` (settings, discovery, setup, certificate, `MailServerError`), which the wizard sees through `MailServerAccounts` (`src/app/mailServers.ts`, provided only in the apps). `src/platform/native/imap.ts` implements the bridge over Tauri commands.

`createImapModule` (`module.ts`) knows the accounts the native side kept at start (their settings and names). `connect(setup)` adds an account with what the wizard collected; account ids are `imap:<address>`. `ImapSession` has no tokens: it's `expired` once the server refuses the login, and `signIn({ password })` stores a new one (Yahoo/AOL: a new browser sign-in).

### Folders, lists and changes

The native side lists folders with their roles (special-use flags, else names), unread counts, and two views: `v:flagged` (Flagged) and the hidden `v:all` that "Everywhere" searches. Message ids stay the same when mail moves (the server's `EMAILID`/`X-GM-MSGID`, or a location id the native side tracks), cursors and sync tokens are its own opaque strings, and search text (`from:`, `to:`, `subject:`, `is:unread`, `is:starred`, words, `-word`, `larger:N`, `smaller:N`) is translated to IMAP SEARCH there. `ImapProvider` passes these through and maps the JSON to domain values (`mappers.ts`), List-Unsubscribe and invitation parts included.

### Changing mail

Like Graph: archive, trash and spam move into the folder with that role, which `#roleFolder` creates ("Archive", "Trash", "Junk") the first time an account doesn't have one; undo, untrash and not-spam move into the Inbox, because IMAP doesn't remember where a message was. Folders can be created, renamed and moved; deleting one moves it into Trash, or deletes it for good when it's in Trash already. Only Trash and Junk can be emptied.

### Drafts and sending

`saveDraft` builds the message with `buildMessage` (its own `Message-ID` and `Date`) and appends it to Drafts with `\Draft \Seen`, deleting the version before; the draft's id is its message's. Send later (`scheduling: "drafts"`) works like Gmail's: the stored draft carries the `X-Action0-Send-At` marker, the rows read it (it's in `HEADER_FIELDS`), and the Scheduled view (`v:scheduled`) is a `UID SEARCH HEADER X-Action0-Send-At ""` in Drafts, sorted by the marker's time. `sendDraft` builds it once more, sends it over SMTP without the Bcc header (`withoutBcc`), appends a copy with Bcc to Sent (unless the SMTP server keeps one itself, as Gmail's does), and deletes the draft. Once the SMTP server has taken the mail, nothing may look like it wasn't sent: if the copy fails (no room, say), the draft is moved into Sent instead, and if that fails too, the draft stays and `copyFailed` says why (a scheduled one is deleted, or it would go out again). If the server's answer to the whole mail gets lost, nobody knows: the native side answers `unconfirmed`, which becomes `sendUnconfirmed`. Attachments of other messages are fetched through `getAttachment`. The size limit is the SMTP server's `SIZE`, less a third for encoding.

Snooze (`snooze: true`) moves mail into a folder "Snoozed (action0)" (special use where the server allows it, else found by name; `#roleFolder` makes it on first use) and keeps the return time as a keyword, `$A0Snooze-20261103T0700Z` (UTC); mail that comes back gets `$A0Back` and its `\Seen` cleared, then moves; opening it removes the mark. The `flags` call takes keywords to add and remove and a prefix to clear (an older time's keyword). The native side reads both keywords into `snoozedUntil` and `backFromSnooze` (`imap/parse.rs`) and lists the hidden view `v:back` (Inbox mail with `$A0Back`). The keywords are stored before the move, so a server that refuses keywords makes the snooze fail with its reason; one that accepts them without keeping them loses the time, and the mail waits in Snoozed until it's unsnoozed by hand.

### Senders and signatures

`SenderStore` (`src/providers/senderStore.ts`) keeps what IMAP servers and Graph can't: an account's further From addresses with their settings and its catch-all domains under `a0.settings.senders.<accountId>`, and the signatures under `a0.settings.signatures.<accountId>`. The account's own address (with the name given when adding it) is always first and can't be removed; removing an address drops its signature. Mail goes out from whatever address the draft names: it's the `From` header and the SMTP sender, and the server decides whether it accepts it. Address suggestions come from the CardDAV address books of the account's calendar server, else of calendar-only servers (`searchContacts` from `contactsFor` in `src/app/caldav.ts`), and then from recent mail (`recentToo`); without any, from recent mail only ([caldav.md](caldav.md#contacts)).

## Filters and automatic replies

Each module creates a filter provider next to the mail provider (`createFilters`). The data layer (`src/data/filters.ts`) loads the setup into memory only and makes every change optimistic; `src/data/filterMatches.ts` runs "Also apply": it looks at the newest 1,000 messages at most that `searchOf` finds where the server runs filters (`scope`: Gmail's All Mail, else the Inbox), checks `hasAttachment` itself, and applies the actions as the usual intents (labels and flags first, then out of the Inbox, Trash last), one after the other, so the undo toast can take all of it back. If a step fails, the error toast undoes the ones before it. The editor counts matches while you type, but saving looks again for exactly the conditions being saved, before anything is saved. Forwarding never applies to existing mail.

Editing changes only what differs from the server's version: a field the user didn't touch keeps its exact values (`FilterEditor`), and each provider writes a condition that reads the same back as it found it. In the editor, commas separate values; one with a comma of its own is in quotes (`describe.ts`), which stay part of the value where they mean something (`phrases`: Gmail's exact phrase).

### Gmail filters

`GmailFilterProvider` (`src/providers/gmail/filters.ts`) uses `settings/filters`, `settings/vacation` and `settings/forwardingAddresses`. Reading works with the mail scope; changes need `gmail.settings.basic`, so without it the setup is `readOnly` (from `ScopedSession.hasScopes`) and Settings offers **Allow editing**; a 403 on a write is `settingsNotAllowed`.

- Gmail filters have no names, order or on/off. Gmail can't change a filter, so `update` reads it, creates the new version (without retrying the POST) and only then deletes the old one: a refused edit leaves the old filter in place. If deleting fails, `update` asks whether the old one is still there, and if so takes the new one back; when it can't tell or can't take it back, it says that both may be active (`filterDoubled`). An edit that changes nothing writes nothing, since Gmail refuses a second filter that does the same.
- Criteria and label actions action0 doesn't show (`excludeChats`, Important, Categorize as) are kept. Lists are written as `a OR (two words)`, and read from `a OR b`, `(…)` and `{…}`. Without the parentheses OR only joins the words next to it, so `summer sale OR black friday` reads as one value, as Gmail understands it. Only `Label_…` ids count as user labels.
- Forwarding goes only to addresses verified in Gmail (checked before posting: `forwardNotAllowed`); the editor links to Gmail's forwarding settings when there are none. A duplicate filter is `filterExists`.
- The vacation responder is replaced as a whole on each save, keeping the fields action0 doesn't show (`restrictToDomain`); the first and last day are local days, the end the last millisecond of the last day.
- `searchOf` writes Gmail's operators: `from:(a OR b) -(x) has:attachment larger:N`.

### Outlook inbox rules

`GraphFilterProvider` (`src/providers/microsoft/filters.ts`) uses `me/mailFolders/inbox/messageRules` and `me/mailboxSettings` (`automaticRepliesSetting`), both under `MailboxSettings.ReadWrite`.

- Graph replaces `conditions`, `exceptions` and `actions` whole on PATCH, so `update` reads the rule and sends them complete, with the keys action0 doesn't show merged in. Full addresses become `fromAddresses`/`sentToAddresses`, other text `senderContains`/`recipientContains`; a mix goes into `senderContains`/`recipientContains` as a whole, since Outlook wants both an address and a text if a rule has both. Such a rule from elsewhere shows its addresses and "and more", keeps its text, and takes only whole addresses there (`ruleNeedsBoth`). "Doesn't have" is an exception. "Larger/smaller than" is a `withinSizeRange` with one open end (1 GB); a real range shows as "and more". Rules without a name get one from their first condition. `hasError` and `isReadOnly` show on the row.
- `create(position)` posts after the last rule and renumbers `sequence`; `reorder` patches only the rules whose `sequence` changes.
- Automatic replies are `scheduled` whenever there is a first or last day (a missing first day is today; a missing last day is written ten years out and reads back as open). Personal accounts get one message (contacts only through `externalAudience`); work accounts an inside and an outside message with its audience.
- `searchOf` writes KQL: `from:`, `recipients:`, `subject:`, `(subject:w OR body:w)`, `hasAttachments:true`, `size>N`, `NOT …`. Outlook rules can't flag mail, so they have no star action.

### Sieve (mail servers)

`SieveFilterProvider` (`src/providers/sieve/`) keeps the filters of mail server accounts in the Sieve script the server runs, in the apps only. The native side (`src-tauri/src/imap/sieve.rs`, see [desktop-app.md](desktop-app.md#imap-and-smtp)) finds the filter server, logs in with the account's login and moves the active script back and forth over ManageSieve (RFC 5804); reading and writing Sieve happens in TypeScript (`script.ts`).

- The script is split into chunks with their exact text, and only what changes is rewritten, in Roundcube's style (`# rule:[name]`), so Roundcube and action0 edit each other's rules. A rule remembers its parts (`WrittenRule`): conditions and actions that didn't change stay as written, so an exact test (`:is`) stays exact, and comments stay. The provider also remembers rules as they were before an edit or a deletion, so undoing one writes the rule as it was.
- Switching a rule off or on (`toggledFilter`) only wraps its test: `if false # …`, or `if allof (false, …)` for a test of several lines; an `if` with `elsif` or `else` is wrapped in `if false { … }`, since its other branches would run otherwise. Other `if` blocks show as **Custom rule** (on/off and delete only), and actions action0 doesn't show (`fileinto :copy`, plain `redirect`, `setflag`, `discard`) are kept when a rule is rewritten ("and more").
- What the editor offers follows the server's extensions: `body` for the word conditions, `mime` for attachments, `fileinto` for moving, `imap4flags` for read and star, `copy` for forwarding (`redirect :copy`, at most 4 addresses), a Trash folder for Delete, `vacation` for the automatic reply (without it, `capabilities.autoReply` is unset) and `date` with `relational` for its days. The automatic reply is the first rule whose only action is `vacation`, written at the top with the account's From addresses as `:addresses`.
- Every change reads the script, changes it and writes it only if the server still has the same text; otherwise `filtersChanged`, and the list reloads. Sieve rules have no ids, so the provider makes some and follows each rule by its text: an id stays with its rule when action0 switches, edits or moves it (so Undo finds it), and is gone once the rule was changed elsewhere, so a stale id never edits another rule. Reads and changes run one after the other. With no active script, the first change creates and activates one called "action0" ("action0 2" if there's an inactive one by that name, which stays as it is).
- The filter server comes from the account (once found or chosen), a small table of known providers (mailbox.org, Posteo; providers known to have none answer at once), else the IMAP host on port 4190. When none answers, `load` fails with `noFilterServer` and Settings offers **Use another server** (`filterServer.choose`).
- `searchOf` uses the IMAP search syntax (`from:`, `to:`, `subject:`, words, `-word`, `larger:`, `smaller:`, and `{from:a from:b}` for a field with several values).

## Calendars

Each account module creates a calendar provider next to the mail provider (`createCalendar`); iCal subscriptions get one each through the `IcsFactory` (`src/data/calendar.ts`, wired in `src/app/services.ts` and, with the native `fetch`, in `src/main.tsx`), and calendar-only CalDAV servers through `CalendarServersContext` (`src/data/calendarServers.ts`, the apps only). The data layer treats them all as calendar _sources_, keyed by the account id, `ics:<subscription id>` or `caldav:<id>`.

|                | Google (`GoogleCalendarProvider`) | Microsoft (`GraphCalendarProvider`)       | iCal (`IcsCalendarProvider`) | CalDAV (`CaldavCalendarProvider`)                        |
| -------------- | --------------------------------- | ----------------------------------------- | ---------------------------- | -------------------------------------------------------- |
| `canRespond`   | yes                               | yes                                       | no                           | yes                                                      |
| `canEdit`      | yes                               | yes                                       | no (read-only)               | yes                                                      |
| `guestNotices` | `ask`                             | `always`                                  | `always`                     | `always` (server schedules), `ask` (mails sent), `never` |
| `maxReminders` | 5                                 | 1                                         | 0                            | 5                                                        |
| `reminderSync` | none (marks kept in this browser) | Outlook's reminder list                   | none                         | none                                                     |
| Colours        | Google's eleven                   | The account's categories, several         | shown                        | The same eleven as CSS names                             |
| Busy/free      | busy, free                        | also tentative, away, elsewhere           | shown                        | busy, free                                               |
| Files          | In Drive, 25 files, 25 MB         | In the event, 25 MB (20 MB personal)      | shown                        | In the event, 2 MB                                       |
| Access         | Optional scopes, asked on demand  | Optional consent to `Calendars.ReadWrite` | Always granted               | `setup: "server"`: missing until the server is set up    |

The CalDAV provider has its own document: [caldav.md](caldav.md).

### Google Calendar

`src/providers/gmail/calendar.ts` uses the Calendar API v3 through a `GmailHttp` with its own base URL, so it shares retries and error handling with Gmail. Access needs `CALENDAR_SCOPES` (`calendar.calendarlist.readonly` and `calendar.events`); without them, calls reject as `unavailable` with `calendarAccessNeeded`, and `requestAccess()` asks for them through the session's `requestScopes`.

- **Calendars:** `calendarList` entries the user can at least read. A calendar is shown by default if it is the primary one or selected in Google Calendar, read-only for the `reader` role, and offers Google Meet if its conference properties allow it.
- **Events:** `events.list` with `singleEvents=true`, so Google expands repeating events; cancelled ones are left out. Event ids are unique per calendar only, so the adapter's `EventId` is `<encoded calendar id>/<event id>`. Descriptions are HTML, the meeting link comes from the conference data or `hangoutLink`.
- **Reminders:** only on-screen (`popup`) ones count. An event that uses the calendar's defaults gets the defaults from the event list's answer. Writing reminders keeps the event's email reminders (its own, or the calendar's default ones); they count towards Google's limit of five, so `loadForEdit` gives the event's own `maxReminders`.
- **Writes** carry `sendUpdates=all` or `none` (from `WriteOptions.notify`) and `conferenceDataVersion=1`. New events get an id chosen by the client, so a repeated request can't create two (a 409 means an earlier attempt worked). Series are changed through their master event with RRULE lines (`src/core/recurrence.ts`); "this and following" inserts a new series and then ends the old one, counting earlier occurrences (`instances`) when the rule has a `COUNT`; if the second step fails, the new series is deleted again (`splitSeries`). Google merges a `PATCH` into what it has, so switching between all-day and timed clears the other kind of time with `null`.
- **Colour and busy/free:** `colorId` and `transparency`. The app shows the colours Google Calendar's own interface shows, which aren't the ones `colors.get` returns.
- **Files:** an event only links to files in Drive (`attachments[]`, written with `supportsAttachments=true`). `GoogleDrive` uploads new ones before the event is written, into a folder "action0" it marks as its own (`appProperties`), and lets every guest read them (`permissions`, without a mail from Drive, one after the other since Drive refuses parallel changes to one file); a guest added later can read the files that are there, too. The scope `drive.file` reaches only files action0 created, so files attached elsewhere are linked, not loaded. Guests Drive refuses are reported (`notShared`), the event stays saved. If the event can't be written, and on undo, the files go into Drive's trash. Without the permission `attachments.access()` is `missing`; a project without the Drive API fails as `driveApiDisabled`.
- **Undo:** changes patch the old values back. A deleted event is restored by setting its status back to `confirmed` (Google keeps deleted events as cancelled for a while), or recreated as a copy if that fails.
- **Answers:** `respond` sets your attendee status with `sendUpdates=all`. `findInvitation` searches the primary calendar by `iCalUID`.

### Microsoft Graph calendars

`src/providers/microsoft/calendar.ts` uses a `GraphHttp` whose tokens come from `session.tokenFor(CALENDAR_SCOPES)` (`src/providers/microsoft/module.ts`).

- **Time zones:** events are read with `Prefer: outlook.timezone="UTC"` and converted to instants; all-day events become dates. Graph names zones the Windows way, so `zones.ts` translates: `ianaZone` maps Graph's `originalStartTimeZone` to IANA, `windowsZone` maps an IANA zone to the Windows name Graph accepts (zones CLDR doesn't list get the Windows zone with the same offsets all year, else "UTC"), and `usableZone` falls back to the browser's zone. The table comes from CLDR's `windowsZones.xml` (`windowsZones.ts`, Unicode License) and is loaded on first use (`loadZones`), outside the main bundle. Writes send the wall-clock time and the Windows zone name.
- **Calendars:** `me/calendars`; every calendar is shown by default, read-only when `canEdit` is false, and offers Teams when `teamsForBusiness` is allowed. New events default to a 15-minute reminder.
- **Events:** `calendarView` per calendar, which expands series. Cancelled events are left out.
- **Recurrence:** Graph's `patternedRecurrence` has its own converters (`src/providers/microsoft/recurrence.ts`: `repeatOfGraph`, `graphRecurrence`, `retimeGraph`, `splitGraph`), used the same way as the RRULE ones; `plannedBefore` counts what a numbered series had planned before a day, deleted occurrences included.
- **Writes:** new events carry a `transactionId`, so Graph ignores a repeated request. Teams meetings (`isOnlineMeeting`) can't be taken off again (`videoCallFixed`), and Outlook's join text in their description stays out of the editor (`splitMeetingText`). Graph always notifies guests. Deleted events can't be brought back, so undo creates a copy (an occurrence comes back as an event of its own).
- **Reminders:** one per event (`isReminderOn`, `reminderMinutesBeforeStart`). `reminderSync` lists due reminders from `reminderView` and dismisses and snoozes through `dismissReminder` and `snoozeReminder`, so the state is shared with Outlook on every device.
- **Colour and busy/free:** `categories` (by name) and `showAs`. The category list needs `MailboxSettings.ReadWrite`, which the mail's token has and the calendar's hasn't, so `listColors` uses the mail's client. Outlook's `showAs: "tentative"` is about the user's time, not the event's `status`.
- **Files** are in the event (`me/events/{id}/attachments`; `attachmentUpload.ts` is shared with mail: up to 3 MB in one request, bigger ones through an upload session). Outlook sends invitations as soon as an event has guests, so a new event with files is created without them, gets its files, then its guests; if a step fails, it's deleted again and nobody has heard of it. Changes add and remove files before the event itself is patched, so the update carries them; if nothing else changes, the text is written again as it is to make Outlook send one. Graph can't restore a file: removed ones stay in memory for undo. A split series gets copies of the files; links to OneDrive can't be copied or removed (`notCopied`, `fixed`).
- **Answers:** `respond` posts `accept`, `tentativelyAccept` or `decline` with `sendResponse: true`. `findInvitation` searches `me/events` by `iCalUId`.

### iCal subscriptions

`IcsCalendarProvider` (`src/providers/ical/IcsCalendarProvider.ts`) reads one subscription (`IcsSubscription`: id, URL, name, colour, kept in the settings in localStorage):

- `icsUrl` turns `webcal://` into `https://`. The file is fetched without cookies, referrer or HTTP cache (the address itself is the secret), and one download is shared for a minute.
- In the web app the browser can only read servers that allow it (CORS). No answer at all becomes `icsBlocked`, an HTTP error `icsNotFound`, a file without `BEGIN:VCALENDAR` `icsUnreadable`, an address that isn't one `icsBadUrl`. The desktop app passes its native `fetch`, which has no CORS limits.
- [ical.js](https://github.com/kewisch/ical.js) is loaded on first use. The provider registers the file's `VTIMEZONE`s and expands repeating events itself (at most 5000 occurrences per series in a range). Each occurrence's id is `<UID>/<start>`.
- Reminders come from `VALARM`s with `DISPLAY` or `AUDIO` actions, relative to the start or end, or at a fixed time.
- `COLOR` (a CSS colour name, RFC 7986) gives an event its colour (`cssColor`), `TRANSP:TRANSPARENT` makes it free, `ATTACH` its files (`src/providers/ical/attachments.ts`): content inside the file, or `http(s)` addresses, which only open; anything else is left out.
- It is read-only: every change rejects with `readOnlyError()` (`calendarReadOnly`), and `respond` rejects too.

## Contacts

Each account module creates a contacts provider next to the mail provider (`createContacts`): Google, Microsoft, the IMAP module (through `CaldavServices.accountContacts` in `src/app/caldav.ts`) and the demo. Calendar-only CardDAV servers get one each through `CalendarServerSources.contactsFor` (`src/data/calendarServers.ts`, the apps only), for servers that have address books or haven't been checked yet. The data layer treats them all as contact _sources_ keyed by the account id or `caldav:<id>`, keeps their snapshots in memory only and makes every change optimistic ([architecture.md](architecture.md#contacts)).

|                    | Google (`GoogleContactsProvider`)                         | Outlook (`GraphContactsProvider`)                      | CardDAV (`CardDavContactsProvider`)                   |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Access             | Read scope at connect (`readOnly`); write scope on demand | `Contacts.ReadWrite`, at connect or **Allow contacts** | `setup: "server"`: missing until the server is set up |
| Address books      | One (`contacts`)                                          | The default Contacts folder and its sub-folders        | Every address book under the login's home             |
| Groups             | Labels and Starred                                        | Categories (with colours)                              | The cards' CATEGORIES                                 |
| Changes since      | Sync tokens (connections and Other contacts)              | Delta links per folder                                 | `sync-collection` or ETags, per address book          |
| Conflicts          | The person's etag                                         | `If-Match` with the change key                         | `If-Match` with the ETag                              |
| Deleted, then undo | Recreated as new contacts (with every writable field)     | Recreated in their folders (with every field)          | The same card put back at the same address            |
| Pictures           | Google's photo URL                                        | Fetched (`photo/$value`) for the open contact          | Embedded in the card, as a `data:` URL                |

### Google Contacts

`src/providers/gmail/contacts.ts` uses the People API through a `GmailHttp` with its own base URL (`PEOPLE_API_BASE`).

- **Access:** reading needs `contacts.readonly` (`CONTACTS_READ_SCOPE`, asked for when connecting, optional), so a source without it is `missing` and `load` rejects with `contactsAccessNeeded`. Changes need `https://www.googleapis.com/auth/contacts` (`CONTACTS_WRITE_SCOPE`), an on-demand scope of the web session, so nobody reconnects for it: without it the source is `readOnly`, and `requestAccess` asks for it together with `contacts.other.readonly` (declining only the Other contacts still allows editing). Every write without it rejects with `contactsAccessNeeded`.
- **Loading:** `people/me/connections`, `otherContacts` and `contactGroups` in parallel, 1000 per page. Connections and Other contacts are read with `requestSyncToken`; the snapshot's token holds both sync tokens, the next load asks only for changes and applies them to the previous lists (deleted people go away), and an expired token loads everything again. Groups always load whole. Without the Other contacts scope there are none.
- **The model:** one address book, `contacts`, read-only unless access is `granted`. Groups are the user's labels plus Starred; Google's system groups (My Contacts, Friends, Family, Coworkers, …) are hidden, but writes keep a contact's memberships in them, and new contacts always go into My Contacts. Only the user's own contact data is shown (not a linked Google profile's, which updates can't change). Nickname and job are the entries Google marks as primary, and a change goes to those. Google types other than home, work, other (and mobile for phones) become kind `other` with Google's name as the label. Google's placeholder pictures count as none; photo URLs are asked for at 200 px. Labels are renamed with `PUT contactGroups/{id}` (the current etag read first) and deleted with `deleteContacts=false`; the members are read first, so undoing a delete creates the label again (a new id) and adds them back. Starred and the other system groups are `fixed`: no rename, no delete. Pictures are set with `updateContactPhoto` and removed with `deleteContactPhoto`; the previous bytes are read first (in the original size) so the undo can put them back; if they can't be read, the undo fails as `photoLost` and leaves the new picture.
- **Changes** go one at a time, as Google asks for a user's writes. `update` reads the person first: a different etag (or Google's 400 `FAILED_PRECONDITION`) is `contactChanged`. Then `updateContact` sends only the changed field families (`updatePersonFields`), with unchanged entries exactly as Google had them, so custom types and metadata survive. A 404 is `contactGone`; a 403 is `contactsAccessNeeded`, or `peopleApiDisabled` when the People API is switched off.
- **New contacts:** `createContact`, or `batchCreateContacts` (200 per call) for imports, with progress per batch; a picture goes up afterwards with `updateContactPhoto`, and one that's refused is reported in `photoError`.
- **Merging** (`mergeInto`) reads the others whole and writes one `updateContact`: the changed fields with Google's own entries for them, plus events, relations, chat addresses, custom fields and the like that the kept person doesn't have.
- **Deleting** first reads the whole people (every writable field: events, relations, …) and their pictures, then `deleteContact` or `batchDeleteContacts` (500 per call). Undo creates them again from that, picture included. Other contacts can't be deleted (`addressBookReadOnly`); **Add to contacts** is `copyOtherContactToMyContactsGroup`, and its undo deletes the copy.
- **Address suggestions** (`searchContacts`) are unchanged: the People API's search endpoints, see [Gmail](#contacts-senders-and-signatures).

### Outlook contacts

`src/providers/microsoft/contacts.ts` uses a `GraphHttp` whose tokens come from `session.tokenFor(CONTACTS_SCOPES, "contactsAccessNeeded")`. New accounts consent to `Contacts.ReadWrite` while connecting; for older ones, `access()` is `granted` until the first token request fails, then `missing`, and **Allow contacts** calls `requestScopes`.

- **Address books:** the default Contacts folder (the fixed id `contacts`, reached through `me/contacts`; its Graph id is learned from the sub-folders' `parentFolderId` or a contact, and kept in the token with Outlook's name for it) and its sub-folders, found recursively through `childFolders`.
- **Changes since:** each folder is followed with `contacts/delta` (pages of 200), its links kept in the snapshot's token. An expired link or a refused delta starts a fresh round, then falls back to a plain listing; errors such as a missing permission, being offline or throttling are passed on instead.
- **Groups** are Outlook's categories (`me/outlook/masterCategories`, with their colours); a contact's categories are names, so the group id is the name. Categories used on contacts but missing from the list show without a colour. `createGroup` adds a category with a colour picked from its name (or returns the one that exists, marked `existed`, so it's never deleted by an undo). Categories can't be renamed (Graph keeps a category's name), so `renameGroups` is false; `setGroupColor` PATCHes the master category (found by name) with one of the 25 presets (`groupColors`), and `deleteGroup` deletes it while contacts keep the name, so undoing recreates it with the same name and colour and they're back in it. Pictures can be set with `PUT photo/$value` on work accounts only and never removed (Graph supports neither deleting contact photos nor changing them on personal accounts); undoing a new picture where there was none fails for that reason.
- **Fields:** 3 email addresses without kinds; `businessPhones` (2), `homePhones` (2) and `mobilePhone`; one home, business and other address; the business home page as the one website; given, middle and surname, nickname, company, job title, department and personal notes. Everything is fitted to these limits (`GRAPH_CONTACT_CAPABILITIES`, `fitTo`) before writing. Outlook keeps a birthday at midnight of the zone it was entered in, so it's read as the nearest whole day in UTC and written as `YYYY-MM-DDT11:59:00Z`; it needs a year. The display name follows the name when it changes, or when it was only ever built from the fields.
- **Writes:** `update` PATCHes only the changed properties with `If-Match`; 412 (or 409 `ErrorIrresolvableConflict`) is `contactChanged`, 404 `contactGone`, and undo PATCHes the old values back. Imports go through `$batch` (20 per request) with progress per batch; pictures go up one by one afterwards (`putBlob`), and a failed upload is reported in `photoError`. Merging also fills fields action0 doesn't show (spouse, manager, children, chat addresses, …) and takes over a picture where the kept contact has none (work accounts; it stays when the merge is undone).
- **Deleting** reads each contact whole first, so undo brings back fields action0 doesn't show; pictures are kept for undo only when 20 contacts or fewer are deleted. Undo creates them again in their folders, with new ids.
- **Pictures:** Graph has no reliable "has a photo" flag, so every contact's photo is `fetch`; `photo()` reads `photo/$value` (404: none), and the UI asks only for the open contact's.
- **Address suggestions** (`searchContacts`) still come from `me/people` (`People.Read`), see [Microsoft Graph](#contacts-senders-and-invitations).

### CardDAV address books

`CardDavContactsProvider` (`src/providers/caldav/CardDavContactsProvider.ts`) serves one login: a mail server account's calendar server (`accountContacts`) or a calendar-only server (`sources.contactsFor`). It shares the login's `CardDavAddressBooks` (`src/providers/caldav/contacts.ts`) with the address suggestions, so both read the same stores. The apps only; the setup and the native side are in [caldav.md](caldav.md#contacts).

- **Access** is `granted` once the login has an address book home, or might have one (a server set up before address books were looked for is checked on the first load); otherwise `missing` with `setup: "server"`, and the UI offers **Set up calendar and contacts** (the calendar server dialog).
- **Loading:** the address books are listed on every load (`PROPFIND` of the home: display name, write privilege, sync token), so new ones appear; each is a `DavStore` brought up to date with `sync-collection` or ETags and `addressbook-multiget`. Group cards (`KIND:group`, Apple's `X-ADDRESSBOOKSERVER-KIND:group`) are kept but not listed. The first writable address book is the default; read-only ones say so. A contact's id is its object URL and its version the ETag; groups are the union of the cards' CATEGORIES (`createGroup` sends nothing: a group exists once a contact has it). Pictures count only when embedded in the card. Renaming or deleting a category rewrites the CATEGORIES line (and REV) of every card that has it, up to four at a time with progress, everything else byte for byte; a conflict puts the cards already changed back and fails as `contactChanged`, and the undo puts every old text back. `setPhoto` sets or removes `PHOTO` (3.0 `ENCODING=b;TYPE=JPEG`, 4.0 a `data:` URI). Categories exist only on cards, so there's no empty "New group" (`emptyGroups` is false).
- **Writes** are conditional. A new contact is a `PUT` of `<book>/<uid>.vcf` with `If-None-Match: *` (a new vCard 3.0 card, or for imports the card itself, given a UID if it has none and converted to 3.0 if it was 2.1). A change re-reads the object (a different ETag is `contactChanged`), edits the card in place (`editCard`) and puts it with `If-Match`; a delete sends `DELETE` with `If-Match`. A 412 reloads the address book and fails as `contactChanged`; a read-only address book fails as `addressBookReadOnly` without a request (a 403 too); 404 or 410 is `contactGone`; a refused login is `auth-required` with `contactsLoginRefused`. A server that answers a `PUT` without an ETag is read again, so the next change can use it. Imports create up to 4 contacts at a time.
- **Undo** is exact: a change puts the previous text back, and a delete puts the stored cards back at their addresses with `If-None-Match: *`. Address data arrives inside XML, whose parser turns CRLF into LF, so cards get their CRLF back before they're edited or put back. `rawCard` gives the stored card, so an export writes it unchanged.

### vCard

`src/providers/vcard/vcard.ts` reads and writes vCards for the CardDAV provider and for import and export, splitting and unfolding the lines itself and reading each property with ical.js.

- **Reading** (`readCard`, `fieldsOfCard`): vCard 3.0 and 4.0, and 2.1 (bare types like `TEL;CELL`, quoted-printable, character sets and base64), which is converted to 3.0 first (`fromVcard21`). Apple's item groups and labels are read; fax and pager numbers and other types become labels; a birthday without a year (`--MMDD`, or Apple's year 1604 with `X-APPLE-OMIT-YEAR`) has none. A card with properties outside `ContactFields` (IM handles, anniversaries, …) says so (`more`), for the import preview.
- **Changing a card** (`editCard`) rewrites only the families whose values changed; values that stayed keep their lines, parameters and labels, unknown lines stay byte for byte, VERSION stays first (ical.js picks the vCard version from the first property) and REV is updated. Merging passes the other cards as `donors`: values they have come with their own lines and labels, lines action0 doesn't show are added (one-per-card properties only where the card has none), and their picture if it has none.
- **New cards** (`newCard`) and exports are vCard 3.0 with a UID, base64 pictures and, for a birthday without a year, `BDAY;X-APPLE-OMIT-YEAR=1604:1604-MM-DD`.
- **Files:** `createContactCards()` is the `ContactCards` service (`AppServices.contactCards`, the UI's `useContactCards`): `parse` splits a .vcf file into `ParsedCard`s, skipping unreadable cards and group cards; given bytes, `decodeVcf` reads them as UTF-8 or UTF-16, else line by line in the character set a line names (`CHARSET=`), and as Windows-1252 without one; `format` writes one .vcf file, CardDAV cards as stored (`raw`).

## Fake provider and demo data

`src/providers/fake/` holds in-memory providers that follow the same rules as the real ones: views are computed, counts are derived from the messages, results are sorted by date, and writes change what later reads return. Tests use them through `renderApp()` (`src/test/renderApp.tsx`), and the demo accounts are built from them.

### `FakeMailProvider`

`FakeMailProvider` (`src/providers/fake/FakeMailProvider.ts`) takes `FakeMailData`: mailboxes, messages, attachment bytes, the account's own address (`me`), contacts, label colours, senders, and `folders`, which switches between two modes:

| Mode                     | Capabilities                                                                                                        | Behaviour                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Label (default)          | `mailboxKinds: ["label", "view"]`; labels can be renamed, coloured, nested and hidden                               | Like Gmail: archive removes the Inbox, move adds `to` and removes `from` unless it is a view, trash adds Trash and keeps the other labels                       |
| Folder (`folders: true`) | `["folder", "label", "view"]`, `focusedInbox`; folders can be renamed and nested, labels (categories) only coloured | Like Outlook: archive, trash, spam and move put the message into exactly one folder, untrash and not-spam into the Inbox; deleting a folder moves it into Trash |

Like Gmail, messages in Spam or Trash show up only there. Search matches plain words (case- and accent-insensitive) in subject, sender, recipients and snippet; there are no operators. Cursors are offsets, and `changesSince` reads a change log with a version number as its token.

Its data can turn on `editSenders` (addresses managed in action0, as for IMAP and Outlook; `src/ui/fromAddresses.test.tsx`). Options and switches for tests: `latencyMs` (simulated network delay), `failWrites` (every write fails, to exercise rollback), `contactsUnavailable`, `signaturesReadOnly`, `oneClickRequests` (the unsubscribe URLs it "sent"), and `arrivals`, which lets a new message "arrive" every so often; the arrival is checked inside `changesSince`, so no timers run in the provider.

`FakeFilterProvider` (`src/providers/fake/FakeFilterProvider.ts`) keeps the demo accounts' filters and automatic reply in memory (`demoFilters.ts`): Gmail-style for the first account (no names, order or switch; a verified forwarding address; one filter with parts action0 doesn't show), Outlook-style rules for the work account. Like the real ones they don't act on the demo's mail. Tests set `failWrites` and `readOnly` (as without Gmail's settings permission). Its `searchOf` searches the first value of each condition as words.

### `FakeCalendarProvider`

`FakeCalendarProvider` (`src/providers/fake/FakeCalendarProvider.ts`) builds events from templates placed relative to "now" (weekdays of a repeating event, or a day offset from this week's Monday). It supports answers, editing with series scopes and undo. Options: `access` (start as `missing` to test "Allow calendar"), `guestNotices` (`ask` like Google or `always` like Microsoft), `syncedReminders` (one reminder per event with an Outlook-like `reminderSync`; otherwise up to 5), `filesInDrive` (files need a permission first and are shared with the guests, like Google's). Its data says which colours or categories and busy/free options there are. Tests can set `unshareable` (guests a file can't be shared with), `failWrites` (changes fail) and `failMails` (changes go through, their mails don't: `onUnsent`), and read every write from `writes`.

### `FakeContactsProvider`

`FakeContactsProvider` (`src/providers/fake/FakeContactsProvider.ts`) keeps a demo account's contacts in memory, Google-like (any number of values with kinds, labels and Starred, Other contacts, a picture by URL) or Outlook-like (folders, categories, Outlook's limits). Writes check the version like the real ones (`contactChanged`), and undoing a delete creates new contacts, as Google and Outlook do. Groups rename, recolour (Outlook-like) and delete like the real ones (a deleted Google-like label comes back with a new id), and pictures set and removed (Outlook-like: set only). Tests set `failWrites`, `failPhotos`, `failColors` or names in `undeletable`, start with `access` `missing` or `readOnly` (through `DemoModuleOptions.contactsAccess`) and count `loads`. The demo data (`demoContacts.ts`) gives the first account about 20 contacts matching the demo mail's people, labels, two pairs of duplicates and three Other contacts, and the work account two folders (Contacts, Suppliers), two categories and one duplicate.

### Demo accounts

`createDemoModule` (`src/providers/fake/module.ts`) is the `demo` provider module. It needs no sign-in (`StaticAuthSession`) and simulates 150 ms of latency. It has two accounts:

| Account                  | Data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo:demo@example.com`  | Gmail-like (`createDemoData` in `demoData.ts`): about 200 messages with timestamps relative to now, made reproducible by a seeded random generator; labels, inbox categories, two send-as addresses with signatures, contacts, attachments (a PDF, pictures), newsletters that offer unsubscribing, and an invitation mail. A new message arrives every 2 minutes (`createDemoArrival`). Its calendar (`demoCalendar.ts`) has Work, Personal and Holidays calendars and the event the invitation mail is about (`DEMO_INVITATION_UID`). |
| `demo:demo@work.example` | Outlook-like (`createWorkDemoData` in `demoWork.ts`): about 40 messages in folders (`folders: true`), with categories in Outlook's colours, timed between the first account's so All inboxes mixes them. Mail arrives every 3 minutes (`createWorkArrival`). Its calendar (`createWorkDemoCalendar`) is coloured by categories, tells guests by itself and keeps reminders like Outlook.                                                                                                                                                |

Opening the app with `/?demo` adds the first account through `registry.add("demo")` and the second through `registry.addKnown` (`src/main.tsx`). Tests replace the data, clock, calendar, contacts and arrival interval through `DemoModuleOptions`.

## Adding a provider

The checklist below applies to any provider; the IMAP provider is the most recent example of following it. Follow the way of working in [CLAUDE.md](../CLAUDE.md#how-we-work-mandatory): plan, outline, implement, test, one feature at a time.

1. **Provider type.** Add the type to `ProviderType` (`src/core/model.ts`) and to `PROVIDER_TYPES` in `src/accounts/accountStorage.ts`; otherwise saved accounts of that type are dropped when the list is loaded.
2. **Capabilities.** Decide `capabilities` honestly (see [Capabilities](domain-model.md#capabilities)). An IMAP account is a folder account: `mailboxKinds` with `folder` (and `view` if you add computed views), and `mailboxEditing.folder` for what folder management allows. Set `threads` only if conversations can be listed; set `contacts`, `senders` and `signatureStore` to match what the server offers. Turn off what you can't do: the UI hides it.
3. **Mailboxes.** Map the server's mailboxes to `Mailbox` with the right `kind`, `role` (IMAP SPECIAL-USE flags map directly), `selectable` (`\Noselect` is `false`), `hidden`, `assignable` (`false` for Sent and Drafts) and `counts`. Return them in display order.
4. **IDs and cursors.** Choose id formats that are opaque to everyone else, and keep invented ids recognisable to the provider itself (Graph prefixes its views with `view:`). Message ids must stay the same when a message moves or changes labels: the data layer, selections, undo steps and URLs rely on it. IMAP UIDs are per folder, so an IMAP adapter has to give messages stable ids itself, with RFC 8474's `EMAILID` where the server supports it, or with its own mapping. Cursors can be offsets or snapshot keys, as long as they come back unchanged.
5. **Implement `MailProvider`.** Every method, with `MailError`s (codes and, where the app describes the cause, a `reason`) and `AbortSignal` support. Make the write methods do what `planChanges` predicts for the account's kinds (`src/data/optimistic.ts`): for a folder account, archive, trash and spam move into the folder with that role, and messages in Trash or Spam must not show up in other lists. Retries and concurrency limits belong in the provider's HTTP client, not the query client. Keep message bodies raw: they are sanitized when the reader shows them (`src/security/`). Reuse what's shared: `buildMessage` (`src/providers/mime/buildMessage.ts`) builds raw MIME for sending, `parseAddressList` (`src/core/addresses.ts`) parses address headers, `parseListUnsubscribe` and `parseInvitation` read headers and calendar parts, and `sendOneClickUnsubscribe` sends RFC 8058 requests.
6. **Live updates.** Implement `changesSince` with an opaque token (for IMAP, for example per-folder `UIDVALIDITY`/`MODSEQ` state serialized like Graph's delta links) and return `reset: true` when the changes are too many or the token is unusable.
7. **Calendar, filters and contacts (optional).** Implement `CalendarProvider`, `FilterProvider` or `ContactsProvider` and return them from the module's `createCalendar`, `createFilters` and `createContacts`. A read-only calendar can follow `IcsCalendarProvider`; a contacts provider gets its last snapshot back on every `load`, so it can sync without a cache of its own.
8. **Auth session.** Implement `AuthSession` (and `ScopedSession` for permissions asked on demand), or reuse one. `getAccessToken` never opens UI; the HTTP layer calls `markExpired()` when the server rejects the credentials. Credentials follow [security.md](security.md): never in localStorage, and in the desktop app long-lived secrets only on the native side.
9. **Provider module.** Write a `ProviderModule` in `src/providers/<name>/module.ts`: `type`, `label`, `prepare` (load what `connect` needs before the click), `connect` (interactive, builds the `Account` with the id `<type>:<lowercased address>`), `restore`, `createProvider`, `createCalendar`. Accept an optional `fetch`, as the Gmail and Microsoft modules do, so the desktop app can route requests through its native side.
10. **Wiring.** Register the module in `createDefaultModules` in `src/app/services.ts` (for the web app, the desktop app or both); if the provider needs configuration entered at runtime, add a `ProviderSetup` in `createDefaultSetups`. Browsers can't open TCP connections, so an IMAP provider needs a transport on the desktop app's native side (`src-tauri/`, exposed to the UI through `src/platform/native`); plan that with the feature.
11. **Add account wizard.** The card list is `ACCOUNT_TYPE_CARDS` in `src/ui/accounts/accountTypes.ts` (a `comingLater` card is greyed out), with texts in `src/i18n/texts/accounts.ts`. `src/ui/accounts/AddAccountFlow.tsx` sets OAuth providers up with a client ID and signs in with a popup; a provider with another setup gets its own steps, as mail servers do in `MailServerFlow.tsx`, and passes what was entered to `registry.add(type, input)`.
12. **Errors and texts.** Add new causes to `MailErrorReason` (`src/core/errors.ts`) and describe them in English and German in `src/i18n/texts/errors.ts` (the typecheck fails otherwise). All other interface text goes into the catalogue too; see [development.md](development.md).
13. **Tests.** Test the adapter in the Node environment (`// @vitest-environment node`) against a mock server with [MSW](https://mswjs.io/) and `server.listen({ onUnhandledFrame: "error" })`, so an unexpected request fails the test, as `GmailProvider.test.ts` and `GraphProvider.test.ts` do. A stateful fake server like `FakeGraph` (`src/test/graphServer.ts`) keeps tests of writes, drafts and delta sync readable. Never call real servers. Check that the provider's writes and `planChanges` agree. UI behaviour that depends on the provider's model can be tested with `FakeMailProvider` (folder mode is Outlook-like). See [testing.md](testing.md).
14. **Docs.** Describe the adapter here, add setup steps to the README, and record the decisions in the decisions log in `CLAUDE.md`.
