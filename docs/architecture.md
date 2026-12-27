# Architecture

action0 is a mail and calendar client that runs entirely on the user's device. The same React code runs as a static web app (no server of its own: it talks to Gmail, Microsoft Graph and calendar servers straight from the browser) and as a desktop app built with Tauri, which adds a small native side in Rust. This document describes how the code is organised, how the layers fit together and how the main flows run from a click to the provider and back.

- [Two shells, one app](#two-shells-one-app)
- [Layers and import rules](#layers-and-import-rules)
- [Module map](#module-map)
- [The composition root](#the-composition-root)
- [Routing](#routing)
- [State](#state)
- [Flows](#flows)
- [Cross-cutting concerns](#cross-cutting-concerns)

The domain types (mailboxes, intents, capabilities) are explained in [domain-model.md](domain-model.md), the provider adapters in [providers.md](providers.md), the native side in [desktop-app.md](desktop-app.md), and the reasons behind the big choices in [decisions.md](decisions.md).

## Three shells, one app

|                   | Web app                                                        | Desktop app                                                                         | Android app                                                                                                     |
| ----------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Delivery          | Static files (`dist/`) on any HTTPS host                       | Installers built by Tauri; the same `dist/` inside a native window                  | An APK built by Tauri (`src-tauri/gen/android`); the same `dist/` in a web view                                 |
| Sign-in           | Google Identity Services and MSAL.js popups in the page        | The system browser with a loopback redirect; tokens exchanged in Rust               | Google through Play services; Microsoft in a Custom Tab with an `msauth://` redirect                            |
| Long-lived tokens | None: access tokens in sessionStorage, Reconnect when they end | Refresh tokens in an encrypted vault, its key in the OS keychain                    | Microsoft's in the same vault, its key wrapped by the Android Keystore; none for Google                         |
| Network requests  | `fetch` from the page (CORS applies)                           | Through the native side (`net_fetch`), so CORS doesn't apply (iCal from any server) | The same as the desktop app                                                                                     |
| Extras            | —                                                              | Tray, autostart, `mailto:` handler, native notifications, updater                   | Background check and notifications, home screen widgets, Share → action0, `mailto:`, share sheet, release check |

Everything that differs sits behind the `Platform` interface (`src/platform/types.ts`): `web.ts` is the web implementation (with `pwa.ts`, the installable web app: its service worker in `src/sw/`, installing, updates, email links), `native/` the Tauri ones (`desktop.ts`, `android.ts`), loaded only in an app. Only `src/platform/native` may import `@tauri-apps/*`; the rest of the code asks the platform (`usePlatform()`) to open links, save files, show notifications or set the unread badge. The Android app is described in [android.md](android.md).

`src/main.tsx` decides which shell it is in, builds the services (below) and renders `<App>`.

## Layers and import rules

```
            ui/  (React components, hooks that bind data + state to the screen)
             │
   data/   state/   keyboard/   compose/   i18n/   security/   platform/   ai/
     │       │
 accounts/  ─── auth/ (sessions: Google, Microsoft, native)
     │
 providers/ (Gmail, Graph, iCal, fake) ── implement ──▶ core/ (contracts, domain model)
```

The rules, enforced by `eslint.config.js` where it can:

- **`src/core` depends on nothing**: no React, TanStack, Zustand, and no `../` imports. It holds the domain model (`model.ts`), the provider contracts (`provider.ts`, `calendar.ts`, `filters.ts`, `contacts.ts`), intents, errors and pure helpers (reply rules, recurrence, time zones, reminders, `mailto:` parsing, finding and merging duplicate contacts).
- **`ui`, `data`, `state`, `keyboard` and `compose` never import `providers/` or the concrete auth sessions (`auth/google/`, `auth/microsoft/`, `auth/native/`)**. They see accounts only through `AccountHandle` (`src/accounts/types.ts`): an account, its `AuthSession`, its `MailProvider` and optionally its `CalendarProvider`, `FilterProvider` and `ContactsProvider`.
- **Concrete providers are wired in `src/app`**, the composition root.
- **The same goes for the AI assistant**: `ui`, `data`, `state`, `keyboard` and `compose` use its contracts (`src/ai/types.ts`, `backend.ts`, `services.ts`) and never import its protocols, `client.ts` or the web backend ([ai.md](ai.md)).
- **Only `src/platform/native` imports `@tauri-apps/*`.**
- **Providers do no caching**; the data layer (TanStack Query) does.
- **IDs and cursors are opaque.** Only the provider that issued an ID interprets it. The UI combines account and message IDs into a `MessageKey` (`src/core/ids.ts`) but never looks inside the provider's part.
- **Every word on screen comes from `src/i18n/texts`**; ESLint flags literal text in `src/ui`.

## Module map

| Folder           | What lives there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`      | Domain model, `MailProvider` / `CalendarProvider` / `FilterProvider` / `ContactsProvider` contracts, intents and their inverses, `MailError`, ids and keys, compose and reply rules, recurrence, time zones, reminders, `mailto:`, contact helpers (search, duplicates, merging, fitting fields to a provider)                                                                                                                                                                                                                                                                                                                            |
| `src/auth/`      | The `AuthSession` contract; `google/` (Google Identity Services token client), `microsoft/` (MSAL, loaded on first use), `native/` (sessions whose tokens come from the desktop app's native side)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/providers/` | Adapters: `gmail/` (Gmail, Google Calendar and Google Contacts REST), `microsoft/` (Graph mail, calendar and contacts), `imap/` (IMAP/SMTP through the apps' native side), `caldav/` (calendar servers and their CardDAV address books through the apps' native side), `ical/` (iCal subscriptions and the shared iCalendar code), `vcard/` (vCard reading, editing and writing, for CardDAV and .vcf files), `sieve/` (filters of mail servers: the Sieve script reader and writer over the apps' ManageSieve bridge), `mime/` (outgoing MIME), `fake/` (in-memory provider and the two demo accounts), plus each provider's `module.ts` |
| `src/accounts/`  | `AccountRegistry`: restores, adds and removes accounts, one session and provider per account; React hooks (`useAccounts`, `useSignedIn`, …); `mailServer.ts`, the provider-neutral contract for adding IMAP/SMTP accounts                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/data/`      | Server state with TanStack Query: query keys, list and message hooks, the merged All inboxes list, optimistic intents and rollback, live sync, drafts and sending, mailbox management, filters and "Also apply", calendar sources, events, edits and reminders, contact sources, lists, edits and imports                                                                                                                                                                                                                                                                                                                                 |
| `src/state/`     | UI state with Zustand (`uiStore.ts`), settings (`settings.ts`), focus and selection (`selection.ts`, for messages and contacts), the hash router (`router.ts`), the event form                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/compose/`   | Outgoing mail HTML: quotes (their styles limited to the quote, `scopeCss`), signatures, the plain-text version, composer content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/keyboard/`  | The central command registry: bindings, sequences (`g i`), the help dialog's data                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/i18n/`      | English and German texts (`texts/`), language choice, `useT()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/security/`  | DOMPurify sanitizing, what counts as remote content, the mail iframe document with its CSP, the printout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/platform/`  | The `Platform` interface, the web implementation and the Tauri ones (`native/`: desktop, Android)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/ai/`        | The AI assistant without React: contracts, service kinds, protocols (Anthropic, Chat Completions, Responses), streaming, the web backend, the demo AI, mail as text and prompts ([ai.md](ai.md))                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/ui/`        | React components: `layout/` (shell, columns, drawer, toasts), `mailboxes/` (folder tree), `messages/` (list), `reader/`, `composer/`, `actions/`, `pickers/`, `labels/`, `calendar/`, `contacts/`, `settings/`, `reminders/`, `desktop/`, `help/`, `palette/` (command palette), `schedule/` (Send later), `ai/`, `filters/`, `common/`                                                                                                                                                                                                                                                                                                   |
| `src/app/`       | The composition root (`services.ts`), configuration (`config.ts`), runtime provider setup (client IDs entered in the app), `App.tsx` and its providers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/test/`      | Test helpers: `renderApp`, the fake Graph server, Gmail fixtures, storage and viewport fakes (see [testing.md](testing.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src-tauri/`     | The native side of the desktop and Android apps (see [desktop-app.md](desktop-app.md), [android.md](android.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## The composition root

`createAppServices()` in `src/app/services.ts` builds everything once (and once per UI test):

| Service           | What it is                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `registry`        | `AccountRegistry` over the provider modules; restores the saved account list from localStorage                                    |
| `queryClient`     | TanStack Query client (`src/data/queryClient.ts`): no automatic retries (providers retry themselves), refetch on focus, 10 min gc |
| `persistOptions`  | sessionStorage persistence for queries marked `meta: { persist: true }`, at most 10 minutes old, discarded on a new app version   |
| `uiStore`         | The Zustand store, persisted (partially) to localStorage                                                                          |
| `router`          | The hash router                                                                                                                   |
| `commands`        | The keyboard command registry                                                                                                     |
| `setups`          | Provider setups the user can complete at runtime (Google and Microsoft client IDs entered in the Add account wizard)              |
| `icsFactory`      | Creates the calendar provider of an iCal subscription (the desktop app passes its native `fetch`)                                 |
| `platform`        | The web or desktop `Platform`                                                                                                     |
| `ai`              | The AI assistant: its backend (keys in browser storage, or the apps' vault) and a client per set-up service ([ai.md](ai.md))      |
| `mailServers`     | The apps only: adding IMAP/SMTP accounts (settings lookup, connect) and Yahoo/AOL app registrations ([imap.md](imap.md))          |
| `calendarServers` | The apps only: calendar servers (CalDAV) as the calendar and the contacts see them ([caldav.md](caldav.md))                       |
| `contactCards`    | Reading and writing vCard files, for importing and exporting contacts (`src/providers/vcard/vcard.ts`)                            |
| `watchOtherTabs`  | Takes over what other tabs of the web app store (`src/app/otherTabs.ts`, see [Several tabs](#several-tabs))                       |

`createDefaultModules()` decides which provider modules exist: Gmail and Microsoft when their client IDs are known (from the build, else from what the user entered in this browser), IMAP in the apps, and always the demo module. When an account is removed, the registry drops all of its cached queries (every query key starts with `["acct", accountId]`).

`App.tsx` puts the services into React contexts and renders `Shell` (`src/ui/layout/Shell.tsx`), which shows the part of the app the URL names (mail with its three columns, or the calendar or the contacts, each loaded on first use), mounts the global hooks (navigation defaults, live sync, document title, keyboard, reminders) and the overlays (composer, pickers, dialogs, toasts).

## Routing

All navigation lives in the URL hash (`src/state/router.ts`), so Back works everywhere, also between the panes on phones:

| Hash                                                            | Meaning                                                                                   |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `#/`                                                            | Nothing chosen (on phones: the folder tree)                                               |
| `#/<account>/<mailbox>[/<message>]`                             | A mailbox of an account, optionally with a message open                                   |
| `#/all/<account>/<inbox>[/<message>]`                           | All inboxes; `<account>`/`<inbox>` name the context account (the open message's)          |
| `#/all/<view>/<account>/<mailbox>[/<message>]`                  | A combined view (`flagged`, `sent`, `drafts`): the context account's mailbox of that kind |
| `…?q=<text>[&in=all]`                                           | A search in that mailbox, or everywhere                                                   |
| `…&compose=new\|<draft>[&ca=<account>]`                         | A full-screen composer (tablets, phones), so Back closes it; `ca` is the draft's account  |
| `#/calendar/<view>/<date>[/<event>[/edit]\|/new[/<from>/<to>]]` | The calendar                                                                              |
| `#/contacts/<list>[/<contact>[/edit]\|/new\|/duplicates]`       | The contacts: a list (`all`, or a source's address book or group), a contact, the editor  |
| `…?q=<text>`, `…&import`, `…/new?name=…&address=…`              | A contact search; the vCard import preview; a new contact started from mail               |
| `…&settings` / `…?settings`                                     | Settings open over the current place                                                      |
| `…settings=filter\|auto-reply\|template`                        | An editor open over Settings (a filter, the automatic reply, a template)                  |
| `…&original=<message>&oa=<account>`                             | A message's original (headers and source) open over the current place                     |

`Route` is `null` for `#/`, and while the calendar or the contacts are open; `router.part()` says which of the three parts (`mail`, `calendar`, `contacts`) the URL names, and `getCalendarRoute()` / `getContactsRoute()` give their routes. The contacts' list and contact tokens are JSON made by the data layer (`listToken`, `contactKeyOf` in `src/data/contacts.ts`); the router treats them as opaque, like IDs. IDs are URI-encoded but never parsed. The router keeps a history depth counter in `history.state`, so the app knows whether Back stays inside the app.

Settings and a message's original are _overlays_ (`Overlay` in `src/state/router.ts`): they open over the route as a new history entry, so Back closes them; navigating to a new place closes them too, while replacing the place (the cursor moving) keeps them. The original names its account itself, because in All inboxes a row can be another account's than the route's. Closing goes Back if the overlay was opened in this tab, otherwise it's removed from the URL.

`useNavigationDefaults` (`src/ui/layout/`) fills in a place when the URL has none: All inboxes with two or more accounts, otherwise the first account's Inbox. On phones it pushes that on top of the folder tree, so Back leads to the folders.

## State

### Server state (TanStack Query)

Every query key starts with the account (`src/data/keys.ts`), so all data of an account can be dropped at once:

| Key                                                  | Data                                   | Persisted            |
| ---------------------------------------------------- | -------------------------------------- | -------------------- |
| `["acct", id, "mailboxes"]`                          | The account's mailboxes with counts    | yes                  |
| `["acct", id, "messages", mailbox, {search, order}]` | A message list (infinite query)        | without a search     |
| `["acct", id, "threads", mailbox, {search, order}]`  | A conversation list (infinite query)   | without a search     |
| `["acct", id, "message", messageId]`                 | A full message                         | no                   |
| `["acct", id, "thread", threadId]`                   | A full conversation                    | no                   |
| `["acct", id, "senders"]`, `…"contacts", query`, …   | Send-as addresses, address suggestions | no                   |
| `["acct", id, "calendar", …]`, `["ics", key, …]`     | Calendars, events, reminders           | events and calendars |
| `["acct", source, "address-book"]`                   | A contact source's `ContactSnapshot`   | no                   |
| `["acct", source, "contact-photo", contactId]`       | A fetched contact picture (object URL) | no                   |

Persistence (sessionStorage, ≤ 10 minutes) makes a reload show the last lists instantly; message bodies are never persisted, and neither are contacts. A contact source is an account id or a calendar-only CardDAV server's `caldav:<id>` key, so the server's contacts sit under `["acct", "caldav:…"]`.

### UI state (Zustand)

`src/state/uiStore.ts` holds what's on screen: the current list's key, focus, selection and anchor (by `MessageKey`), the composer session and pending sends, the AI panel and its answers, open pickers, menus and dialogs, toasts with their undo steps (sticky ones wait behind newer ones until they're answered), drag state, column widths, tree expansion, list order, settings, reminder marks and account colours.

Only settings-like state is persisted to localStorage (`partialize`): column widths, tree expansion, list order, settings (including the user's templates, `MailTemplate` in `src/compose/templates.ts`, which the composer's picker fills with the recipient's names), reminder marks and account colours. Never mail content. Settings are parsed defensively on load (`src/state/settings.ts`), so an old or edited value can't break the app.

### Several tabs

The web app can be open in several tabs, which share localStorage but not memory. Two things keep them in step:

- **Each tab writes only what it changed.** The UI store's storage (`src/state/sharedStorage.ts`) compares the state with what the tab last had, applies the difference to what's stored now (field by field, `mergeChange`) and writes nothing if there is none. `AccountRegistry` changes the stored list instead of replacing it. A tab that was asleep therefore can't bring back old settings or a removed account.
- **Changes apply in the other tabs at once.** `watchOtherTabs()` (`src/app/otherTabs.ts`, installed by `AppProviders`) listens to the `storage` event: `uiStore.adoptStored()` takes over settings, templates, reminder marks, account colours and the theme, `registry.adoptStored()` accounts added, removed (forgotten with their session) or put in another order, entered client IDs register their module, changed signatures are read again. Column widths, folded folders and the list's order stay each tab's own; the next tab starts with what was stored last.

Tokens are per tab (sessionStorage), so a Google account added in one tab shows Reconnect in the others.

## Flows

### Opening a list

1. A click in the tree (or a shortcut) navigates; the router emits the new `Route`.
2. `useCurrentList()` (`src/ui/messages/useCurrentList.ts`) turns the route into what's listed:
   - a single mailbox: `listSpecOf()` gives the `ListSpec` (mailbox, search, order), and `useMessageList` or `useThreadList` (conversation view) load it;
   - All inboxes and the other combined views (`Route.combined`: Starred, Sent, Drafts): `useUnifiedList()` (`src/data/unified.ts`) builds one source per account (its mailbox of that role, or everything when searching everywhere; accounts without one are left out) and observes their lists with `useInfiniteLists()` (one `InfiniteQueryObserver` per account, since TanStack has no `useQueries` for infinite queries). `mergeByDate()` merges them, showing rows only down to the date every account with more pages has reached.
3. The rows (`ListRow`: `key`, `accountId`, `id`, summary, optional thread) go to `MessageList`, which draws them as a multi-select listbox; `useListController` keeps focus, selection and the URL in sync and loads the next page before the cursor reaches the end, or when none of the loaded rows are left. A next page that fails is asked for once: the end of the list says why and offers **Try again**.
4. The reader (`ReaderPane`) shows the focused row (on phones: the message in the URL) with `useMessage` or `useThread`, and marks it read after the configured delay.

Because each account's part of All inboxes is its own cached list, everything that patches lists (optimistic changes, live sync) works for All inboxes without knowing about it.

### An action, with optimistic update and undo

1. `useMailActions()` (`src/ui/actions/useMailActions.ts`) turns "the selection or the focused message" into targets (`MessageKey`s) and groups them by account.
2. For each account it builds an intent (`archive`, `set-flags`, `move`, `set-labels`, `trash`, …; see [domain-model.md](domain-model.md)). In conversation view a row stands for its messages: flags and labels go on all of them; moves in folder accounts only on those in the current folder (Focused and Other are the Inbox).
3. `usePreviewIntent()` (`src/data/mutations.ts`) predicts the changes with `planChanges()` (`src/data/optimistic.ts`) from what's cached. Nothing changes → an info toast ("Not in the Inbox"), no request.
4. The cursor moves away from rows that will leave the list (`rowsLeaving`, `nextAfterRemoval`), then `useApplyIntent()` runs per account: it stops reloads that would bring the old state back (`pauseReloads` in `src/data/reloads.ts`; first loads go on, and what was stopped loads again afterwards), patches every cached list, conversation, message and mailbox count, and calls the provider (`runIntent`). Changes of the same messages reach the provider in the order they were made (`inOrder` in `src/data/mailQueue.ts`), so an action and its quick undo can't overtake each other; other messages don't wait. If the provider refuses, `takeBack` undoes just this change on the cache as it is by then, so new mail and other changes stay, and an error toast shows.
5. The toast offers Undo; `inverseOf()` builds the reverting intents from the actual changes, and `z` or the button runs them the same way. One toast can undo changes in several accounts (`Toast.undo` is a list of steps).

Mailbox management (create, rename, recolour, delete labels/folders/categories) follows the same pattern in `src/data/mailboxActions.ts` and `src/ui/labels/useLabelActions.ts`. Calendar changes do too, in `src/data/eventEdits.ts`.

### Context menus

Right-click, a long press (`useLongPress`) or the Menu key / Shift+F10 (`isMenuKey`) put a `ContextMenuState` into the UI store: what the menu is for (`rows`, `mailbox`, `account`, `message` or `event`) and where it opens (`MenuPosition`: at the pointer, or below the focused element, flipping up when there's no room). `ContextMenuHost` (`src/ui/common/`) shows the mail menus (`RowMenu`, `MailboxMenu`, `AccountMenu`, `MessageMenu`); `CalendarApp` shows `EventMenu`, since only it knows the placed events, and `ContactsApp` keeps its `ContactMenu` (and the sidebar its source menu) in its own state the same way. A sender's or recipient's name in the reader opens a `PersonMenu` (`usePersonMenu`). Going elsewhere (Back included) closes any of them.

- `ContextMenu` is the one component behind them: a popup at the pointer, or a bottom sheet on phones; an ARIA menu with ↑/↓, Home/End, Enter and Esc, and `data-own-keys`, so the app's shortcuts rest meanwhile. A click only counts after a press that started while the menu was open, so the finger lifting from a long press doesn't choose anything.
- The entries reuse the toolbar's items (`mailActionItems`, `answerItems`, turned into entries by `entriesOf`), so a menu offers exactly what the toolbar does, with the same labels and rules. Rows act on the selection when the row is part of it, else on that row only. A message in the reader passes `exact`: the action is for that message, not its conversation.
- `mailboxMenuItems` decides what a mailbox's menu has; the tree uses it to leave out the ⋯ button and right-click handling where the menu would be empty (Sent in the desktop app, which has no "Open in a new tab").
- In the calendar grid a long press lifts an event to drag it (`useGridGestures`); let go without moving, and `onMenu` opens its menu instead. Events that can't be dragged get the long press from `EventChip` itself.
- Shift+right-click keeps the browser's own menu (`wantsAppMenu`).

### Swiping a row

`useRowSwipe` (`src/ui/messages/useRowSwipe.ts`) turns a finger's sideways movement on the message list into an action. The list has `touch-action: pan-y pinch-zoom`, so the browser scrolls up and down and leaves sideways movement to the hook; the first 10 px decide. What a direction does comes from `swipeItem()` (`swipeActions.ts`): the setting (`swipeLeft`, `swipeRight`) picks one of the row's `mailActionItems`, the same as in its context menu, or nothing if it doesn't apply in this list.

- The finger moves the row's `[data-row-content]` directly, without React; the state (`swipes`) only says which rows show a strip (`SwipeStrip`), and whether letting go runs the action (from 40% of the width, or a flick).
- `MailActions.leavesList()` tells from the same prediction as the action itself whether the row leaves the list. Then it slides out, closes up and the action runs; otherwise it springs back and the action runs at once. A row that's still there afterwards comes back.
- Several selected rows, a second finger, a long press and `pointercancel` end a swipe.

### Dragging mail into the tree

Rows are native drag sources (mouse only). `dragging` in the UI store holds the dragged rows, because `dragover` handlers can't read the drag's data; `MailboxTree` works out from it where a drop may go.

- `useHoverOpen` opens a collapsed item after a second (`HOVER_OPEN_MS`), only in the account the messages belong to. What it opened is in `openedByDrag` in the store, not saved, and gone when the drag ends. A drop moves the items above its target into `toggledNodes`, so they stay open.
- `useDragScroll` (`src/ui/common/`) scrolls the list while the pointer is within 40 px of its top or bottom, faster towards the edge. It listens to `dragenter` too, and after every step the tree looks up what's below the pointer again: not every browser sends `dragover` while the pointer rests. It sets its own scroll position in every frame, so browsers that scroll by themselves at the edge don't add to it.

### The order of the accounts

The order of the stored account list is the order everywhere: whatever lists accounts goes through `useAccounts()` (or `registry.list()`) and must not sort them itself. `AccountRegistry.setOrder(ids)` changes it. Accounts it isn't told about (their provider isn't set up, or another tab added them) keep their place in the stored list, and `registerModule` puts accounts that load later where they're stored.

`useAccountOrder()` (`src/ui/accounts/`) is what the UI calls, with an undo toast. In the tree an account's header is a drag source of its own (mouse only): `accountDrag` in `MailboxTree` holds it, apart from `dragging` for mail, and everything inside an account's `[data-account-section]` is one drop target. `DropLine` is sticky, so it shows even when that end of a long account is scrolled out of view. Elements that change their place in the page lose the focus, so the tree (Alt+↑/↓) and the Accounts list focus theirs again.

### Live updates

`useMailSync` (`src/ui/sync/`) checks every account every 60 s while the app is in front, every 5 minutes in the background, and right away when the tab comes back, the network returns or the desktop app asks (`onPollRequest`). For each account, `createMailSync()` (`src/data/sync.ts`) calls `provider.changesSince(token)` (Gmail's history API, Graph's delta queries) and applies the change set to every cached list of that account: rows update, new mail is inserted by date, removed mail goes away, open searches refetch, counts refresh. Nothing reloads, nothing jumps; the list offers "↑ N new messages" when you're scrolled down. New unread Inbox mail is reported as arrivals, which become desktop notifications while the app isn't in front. Sync pauses while the app's own changes are on their way, so it never brings back a row that just left; if one started or finished while the answer was on its way (`changesMade`), the answer may be from before it, and the check is repeated (three times at most, then the next check takes over from the same token). `onChecked` tells listeners about every check that got through; the Android app passes on what's on screen that way, so its background check doesn't notify about it.

In conversation lists, a change in a conversation that has no row yet loads the whole conversation first (`startingThreads`), so the row shows all its people and its count. With more than 25 of those, or if a load fails, the list reloads instead.

### Drafts, sending and undo send

The composer's content lives in the UI store (`ComposerSession`), never in browser storage. `useComposerEffects` (`src/ui/composer/`) saves it to the account's Drafts about 2 s after typing stops (every 30 s for drafts with more than 1 MB of files), when it closes and before sending. `createDraftSync()` (`src/data/drafts.ts`) runs one save after another per composer, remembers the draft ID across saves (IMAP's changes with every save, so the remembered one wins over the composer's) and keeps attachment bytes in memory so repeated saves don't download them again.

Send saves once more, then moves the session into the send queue (`pendingSends`) for the undo-send period (a setting, default 30 s); a timer sends it, Undo takes it back into the composer, "Send now" skips the wait, and leaving the page meanwhile asks first. The mail stays in the queue until it's sent: if sending fails, `SendQueueBar` says why and offers **Try again** and **Open** until it goes out or is back in the composer. Quitting the desktop app or restarting it for an update goes through `useLeave()` (`src/ui/desktop/useLeave.ts`): unsaved text is saved as a draft, and for mail in the queue the user chooses between sending it now and keeping it as a draft.

Changing From to another account's address moves the draft: its attachments are loaded as bytes, it's deleted in the old account and saved in the new one; a save that finishes for the old account afterwards is ignored.

### Calendar

`useCalendarSources()` (`src/data/calendar.ts`) lists one source per account with calendar access plus one per iCal subscription. `useCalendarData(range)` loads each ticked calendar's events for the visible range and places them (`PlacedEvent`: source, calendar, event, and the colour it shows in, from `useEventColors`). Answers to invitations (`useRespond`) and event edits (`useEventWrites` in `src/data/eventEdits.ts`) are optimistic with undo; repeating events ask for the scope (this event, this and following, all). The editor's values are in the UI store (`eventForm`) with the event as it was when the editor opened (`base`): only what differs from that is written, whatever was loaded meanwhile. If saving fails, the toast stays (`Toast.sticky`) and offers **Open again** (`useReopenEditor`), which brings the editor back with everything typed. Reminders (`src/data/reminders.ts`, `src/ui/reminders/`) look at a background range of upcoming events, independent of the view; Outlook accounts take their reminders, snoozes and dismissals from Graph's reminder view.

### Contacts

`ContactsApp` (`src/ui/contacts/`, loaded on first use like the calendar) shows whatever `#/contacts/…` names. `useContactSources()` (`src/data/contacts.ts`) lists one source per account whose module has `createContacts` (Google, Microsoft, mail server accounts, the demo) plus one per calendar-only CardDAV server with address books (`CalendarServerSources.contactsFor`). `useContactsData()` loads each source that is signed in and allowed to read with `provider.load(cached, signal)`: the provider gets back what it returned last time and applies its sync tokens to it, so the data layer keeps one `ContactSnapshot` per source in memory only, refreshed every 5 minutes (and on returning to the tab, once it's that old). While the app's own change to a source is on its way (`whileBusy`), a refresh returns the cached snapshot instead, so it can't bring back what was just changed (Google's list lags behind its writes).

1. `contactRows(states, list, search, compare)` builds the list's rows: every source's contacts for All contacts, else one source's, address book's, group's or Other contacts; filtered by `matchesSearch`, sorted by name with the locale's collator (names that don't start with a letter last, under "#"), each with its letter heading. Rows are `ContactRow`s keyed by `contactKeyOf(source, id)`; focus is the contact in the URL, the multi-selection is `contactSelection` in the UI store (the same `selection.ts` helpers as mail).
2. Changes go through `useContactActions()` (`src/ui/contacts/`), which asks for permission first where it's missing (`ensureWritable`: Google's write scope, from the click), and `useContactWrites()` (`src/data/contactEdits.ts`), which patches the cached snapshot, calls the provider and restores the snapshot if it refuses. Every provider write returns its own `undo`, which the toast's `revert` (and `z`) runs; a merge is `mergeInto` on the most complete contact plus a removal of the others, undone in reverse; once the merged contact is written it stays, even if others can't be deleted. Saving an edited contact starts from the version the editor was opened with: `rebaseFields` puts its changes onto the contact as it is now, a `contactChanged` reloads and tries again, a question comes up only when both changed the same detail, and a contact deleted meanwhile is created again. Groups made for a change go away again if it fails or is undone (`dropUnused`). A picture that fails, or an undo that would bring contacts back, gets a lasting toast that tries again (`showRetryToast`, `src/ui/common/retryToast.ts`, also used for guests' mails).
3. Imports (`src/data/contactImport.ts`): `useVcardFiles()` reads the files with the `ContactCards` service (`src/data/contactCards.ts`, from `src/providers/vcard/`) into the UI store (`contactImport`), and the route gets `&import`. `previewImport` matches the cards against the target address book (same email or phone number) and counts what it can't store; `runImport` skips the existing ones or merges into them (all cards of one contact at once), creates the rest with `createMany` in chunks of 100, and creates only the groups those cards need. Cancel finishes what's under way and keeps what's done. One undo takes it back in reverse, groups included, and goes on where it stopped if it fails.
4. Mail links: `useContactLink()` gives "Add to contacts" / "Show contact" for an address of an account (in `PersonMenu`, `MessageMenu` and `RowMenu`); a click loads that source's contacts (`ensureContacts`) and opens the contact, or the editor with the name and address; if they can't be loaded it says so instead, since the person may be there already. "Show mail" (`useShowMail`) searches the bare address everywhere: All inboxes with two or more accounts, else the one account.

## Cross-cutting concerns

- **i18n**: `src/i18n/texts/*.ts` keep English and German side by side; `de` is typed as `typeof en`, so a missing German text fails the build. Components use `useT()`. Errors carry a `reason` that the UI translates. Dates and numbers use `Intl` with the chosen locale. See [development.md](development.md#adding-ui-text).
- **Keyboard**: components register `Command`s with `useCommands()`; the `CommandRegistry` (`src/keyboard/registry.ts`) matches single keys and sequences (`g i`, 1 s apart at most), respects each command's `when`, and feeds the help dialog (`?`) and the command palette (Ctrl/⌘+K, `src/ui/palette/`), which lists the commands whose `when` holds next to its places and palette-only actions. A command without keys (like "Filter mail like this" from the reader) only appears in the palette. Text fields and elements marked `data-own-keys` (the composer, menus) keep single keys to themselves, and while a modal dialog is open the global shortcuts rest (`src/app/AppProviders.tsx`, with the checks in `src/keyboard/modal.ts`).
- **Responsive layout**: `useBreakpoint()` gives `wide` (≥ 1024 px: three resizable columns), `medium` (640–1024 px: the tree in a drawer) or `narrow` (< 640 px: one pane at a time, driven by the URL). Touch targets are at least 44 px (`pointer-coarse:` variants); a long press does what a right-click does (the context menu, which offers Select on touch); toolbars that don't fit put the rest into a ⋯ menu (`OverflowToolbar`).
- **Accessibility**: the list is a listbox with `aria-activedescendant`, the tree a tree, menus and pickers follow the ARIA patterns; dialogs trap focus (`useFocusTrap`); screen-reader texts come from the catalogue too.
- **Errors**: providers throw `MailError` with a kind (`auth-required`, `not-found`, `network`, `provider`, …) and, where the app can say it better, a `reason` with parameters (`src/core/errors.ts`). Expired sessions show the Reconnect bar; everything else shows as a toast or inline note. A part that throws while rendering, or whose chunk can't be loaded, is caught by `PartBoundary` (`src/ui/common/PartBoundary.tsx`): around the reader (another mail opens again), the calendar, the contacts, the composer, Settings and Show original, and around the whole app. It says so with **Reload**, which saves the mail being written first (`useLeave`). Lazy loaders that keep their promise (`ical.js`, the Windows zone table, MSAL) forget a failed one, so the next use tries again.
- **Security**: see [security.md](security.md) for tokens, storage, HTML mail and the CSPs.
