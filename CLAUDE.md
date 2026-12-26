# action0 mail client

A mail client built as a purely static web app (HTML, TypeScript, CSS) with no backend. It authenticates with OAuth in the browser and calls the provider's REST API directly. It exists because the Gmail web UI is a poor user experience, so UX quality is the point of the project.

## How we work (mandatory)

Every feature goes through these steps, one feature at a time. Never skip or merge steps.

1. **Plan**: discuss and plan the feature with the user. Wait for explicit approval.
2. **Code outline**: show the planned code changes, as a diff or a detailed outline with comments. Discuss, then wait for explicit approval.
3. **Implement**: build it, then ask the user to try it and wait until they confirm it works. With every request to test, include a recap: a checklist of everything to test, and for each item how best to test it (demo or real account, exact steps, what should happen). Call out what automated tests and the headless browser couldn't verify.
4. **Commit and push**: only after step 3 is confirmed. Work happens on a feature branch; push it and open a pull request. `main` is protected: CI (the `check` job) must pass, and the user merges.

Whenever a decision is needed from the user, offer multiple-choice options (AskUserQuestion) with the recommended option first. Never make the user type out an answer.

Once a decision is approved, record it under "Decisions log" below so it persists across sessions.

## Roadmap

1. Gmail, read-only: Gmail REST API, `gmail.readonly` scope, Google Identity Services (GIS) token model.
2. Gmail features added one at a time: archive, move/label, compose, reply, search, and so on.
3. Exchange Online through Microsoft Graph: MSAL.js, SPA auth code flow with PKCE.
4. IMAP/SMTP (and CalDAV). Browsers can't open raw TCP connections, so these come only to the desktop and Android apps, through their native side, with no proxy (see the desktop app decisions). Keep the provider abstraction ready for such an adapter so it can be added without restructuring.

## Backlog

Features the user asked for, in order; each goes through the four steps when it's next. Remove an entry once its PR is merged.

1. Home screen widgets for the Android app (Inbox and Agenda; plan approved, see the decisions log).

_Shelved until the user brings it back: iOS app (needs an Apple Developer account)._

## Architecture rules

- Each concern has a clear boundary: auth, provider/API access, caching, state, UI. They connect only through TypeScript interfaces. Keep it modular.
- The UI depends only on the provider-agnostic `MailProvider` interface and the domain model, never on Gmail, Graph or IMAP types. Gmail is the first implementation.
- The domain model must support both Gmail labels (a message can have several) and the folder model of Exchange/IMAP. See the decisions log for the agreed model.
- Provider IDs and pagination cursors are opaque strings. The UI never parses them.
- TypeScript strict mode. React + Tailwind, built with Vite.

## Security and storage rules

- Browser storage is only for settings, UI state and short-lived caches with a TTL. Never persist mail content long-term.
- OAuth tokens live in memory or sessionStorage, **never** in localStorage. In the desktop app, refresh tokens live only in the OS keychain (handled in Rust); the UI only ever holds short-lived access tokens in memory.
- AI service API keys in the web app live in sessionStorage; only when the user ticks "Remember in this browser" for that service does its key go into localStorage (the one opt-in exception). In the apps, AI keys and ChatGPT sign-ins live only in the vault.
- HTML mail is sanitized (DOMPurify) and rendered in a sandboxed iframe. Remote images, and any other remote content, are blocked by default.

## UX principles

- Three-column layout: (a) accounts and folder tree, (b) message list of the selected folder, (c) selected message.
- Responsive, and it must work on mobile. On narrow screens the columns collapse:
  - the tree becomes a drawer
  - on phones, one pane is shown at a time, navigated through the URL hash so the back button works
  - every interaction must also work by touch: no hover-only controls, touch targets at least 44px, and a touch alternative to drag and drop
- Never force unnecessary clicks.
- Drag and drop moves messages into folders or labels.
- Keyboard shortcuts everywhere. For example, `a` archives the current message or the selection. The list supports multi-select.
- Undo wherever possible: every action that changes mail gets an optimistic update, an undo toast and `z`. If an action can't be undone (e.g. permanent deletion), it asks for confirmation instead.

## Quality rules

- TSDoc for public interfaces. The README covers setup, including creating the Google Cloud OAuth client.
- `docs/` is the developer documentation (architecture, domain model, providers, decisions, development, testing, building, releasing, desktop app, security). Keep it current when a change affects what it describes.
- Tests use Vitest + React Testing Library. Provider APIs are always mocked; tests never hit real APIs.
- ESLint (strict) and Prettier for deterministic formatting.
- GitHub Actions CI requires tests, lint and format checks to pass on PRs.

## Commands

- `npm run dev`: dev server on http://localhost:5173 (port is fixed: it is the OAuth origin). Demo: `/?demo`.
- `npm run check`: everything CI runs (typecheck, lint, format check, tests, build). Run it before handing work over. For the desktop app also `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` in `src-tauri/` (CI runs them too).
- `npm run container:check`: everything `npm run check` and the three cargo commands run, in Docker (no Rust or WebKitGTK needed). `npm run container:linux` / `container:android` build the AppImage/deb/rpm and a debug APK there into `out/` (see `docs/building-and-deploying.md`).
- `npm run app:dev` / `npm run app:build`: the desktop app (Tauri).
- `npm run android:dev` / `npm run android:build`: the Android app (`scripts/android-setup.sh` installs the toolchain into the home folder first). Android-only Rust is linted with `cargo clippy --target aarch64-linux-android` (see `docs/android.md`).
- `npm test`, `npm run lint`, `npm run format`: individual steps.

## Code conventions

- Module layout and import rules: see `docs/architecture.md`. ESLint enforces that `ui/`, `data/`, `state/`, `keyboard/` and `compose/` never import `providers/` or the concrete auth sessions (`auth/google/`, `auth/microsoft/`, `auth/native/`), that they never import the AI assistant's protocols, `ai/client` or `ai/webBackend` (wired in `src/app`), and that only `src/platform/native/` imports `@tauri-apps/*` (everything else uses the `Platform` interface).
- Tests sit next to the code (`*.test.ts(x)`). Helpers live in `src/test/`. Gmail and Graph tests run in the Node environment against MSW (`onUnhandledFrame: "error"`); UI tests render the whole app with `renderApp()` and the in-memory provider.
- Interfaces that get passed around as functions (subscribe, store actions, router) use function-typed properties, not method syntax (`@typescript-eslint/unbound-method`).

## Decisions log

_Approved decisions go here, newest last, one line each with a short rationale._

- **Mailbox model, JMAP-style (RFC 8621):** a message has a set of `mailboxIds`. Each `Mailbox` has `kind: 'folder' | 'label' | 'view'` (folder = exclusive, label = non-exclusive, view = virtual/query-backed, never a drop target), an optional `role` (inbox, sent, drafts, trash, junk, archive, all, flagged) and a `parentId`. Read/unread and starred are flags (`seen`, `flagged`), not mailboxes. Write operations are intents (archive, move, add label, delete) that each provider translates, gated by provider capabilities. Rationale: the one model fits Gmail, Exchange and IMAP without provider branches in the UI.
- **Message list granularity:** one row per message, not per conversation. Rationale: same behavior for every provider. Conversation grouping may come later as an option.
- **Data layer:** TanStack Query for server state (cache, TTL, revalidation, sessionStorage persistence, later optimistic mutations); Zustand for UI state. The provider layer itself does no caching.
- **Accounts:** multi-account support (several Gmail accounts) from feature 1 on.
- **Feature 1 plan approved** (scaffolding + Gmail sign-in + read-only three-column view):
  - Tokens go in sessionStorage. The GIS token is refreshed on user interaction near expiry, with a "Reconnect" bar as fallback.
  - The account list (provider + email, used as login hint) goes in localStorage.
  - Opening a folder shows the newest message immediately.
  - URL-hash routing (account/mailbox/message).
  - Demo mode backed by the fake provider.
  - Remote content is blocked by a CSP `<meta>` inside the sandboxed iframe, on top of DOMPurify.
  - Package manager: npm.
- **Responsive/mobile in feature 1:** the full responsive shell is part of feature 1. Rationale: building the layout shell once is cheaper than reworking it later.
  - Breakpoints: three resizable columns at ≥1024px; tree as a slide-over drawer with list + reader at 640–1024px; one pane at a time below 640px.
  - Panes are driven by the URL hash, so the back button goes reader → list → tree.
  - Touch: tap opens a message, long-press starts multi-select, targets are ≥44px, nothing depends on hover. Phones get a "Move to…" sheet instead of drag and drop when moving arrives.
  - Mail iframe gets a viewport meta tag; wide mails scroll or scale inside the frame, never the page.
  - `dvh` units and safe-area insets.
  - A PWA is a possible separate feature later.
- **Tooling versions:** TypeScript 6.0.x, not 7, because typescript-eslint only supports versions below 6.1. Upgrade once it supports 7. ESLint 10 with eslint-plugin-jsx-a11y; an npm `overrides` entry accepts jsx-a11y's outdated peer range (it was verified to work on ESLint 10). Remove the override once jsx-a11y declares ESLint 10 support. ESLint 9 is end of life.
- **Go-to shortcuts:** `g` then the first letter of the mailbox (`g i`, `g s`, `g d`, `g a` for All Mail). `a` on its own is reserved for archive. Rationale: one consistent scheme; sequences don't collide with single keys.
- **Branch workflow:** `main` is protected (required CI check `check`, changes only via pull requests, admins included). Each feature gets its own branch and PR; the user merges after CI passes. The very first commit went to `main` directly to bootstrap the repo.
- **Feature 2 (archive + read/unread) decisions:**
  - Gmail accounts switch to the `gmail.modify` scope; read-only tokens trigger a one-click reconnect.
  - Opening a message marks it read after it has been on screen for 1.5 s.
  - After archiving, the cursor moves to the next message below, or the one above at the end of the list.
  - Shortcuts: `a` archive, `Shift+I` mark read, `Shift+U` mark unread, `z` undo.
  - Write operations are optimistic with rollback, and show an undo toast.
- **Feature 3 (move/label + star) decisions:**
  - A plain drag moves: it removes the current mailbox's label and adds the target. Ctrl/Alt-drag only adds the label. Touch uses the pickers instead of drag and drop.
  - `v` opens the Move to… picker and `l` the Labels picker. Changes in the label picker apply when it closes (Enter or click outside), as one undoable action; Esc cancels.
  - Spam and Trash are not move targets yet. They come with a separate delete/spam feature.
  - Starring is included: `s` and clickable stars.
- **Feature 4 (delete + spam) decisions:**
  - Delete moves to Trash and Shift+S reports spam. Inside Trash and Spam the same key undoes it: Delete restores, Shift+S means "not spam".
  - Trash and Spam become drag and picker targets. Trashed or spam messages appear in no other list.
  - Permanent deletion is included: "Delete forever" (Shift+Delete, in Trash and Spam only) and "Empty Trash/Spam". It always asks for confirmation, with Cancel as the default button. This needs the full-access scope `https://mail.google.com/`, so accounts reconnect once.
- **Add account wizard decisions:**
  - "Add account" opens a wizard: choose the account type, then authorize.
  - When Google isn't configured, the wizard shows the Google Cloud checklist and accepts the client ID. It's stored as a setting in the browser; `VITE_GOOGLE_CLIENT_ID` still works and takes precedence.
  - Account types that don't exist yet (Exchange, IMAP) appear as greyed-out "coming later" cards.
  - After connecting, the new account's Inbox opens.
- **Search decisions:**
  - The left column has a folder/label filter (`g f`). Matches show with their parent mailboxes, and ↓/Enter/Esc work in the field.
  - Mail search runs on the server (Gmail's `q`, operators included) as you type, about 0.4 s after the last keystroke. It searches the current folder, with a one-click switch to "Everywhere". `/` focuses the field. The search is part of the URL.
  - The list sorts newest or oldest first, remembered per browser. Gmail only lists newest first, so "Oldest first" fetches all message ids first and then loads details page by page.
- **Composer decisions:**
  - Scope: new mail, autosaved drafts (also reopened from Drafts), and reply, reply all and forward. Adding your own attachments is a separate feature that comes next.
  - The editor is basic rich text built on Tiptap (bold, italic, underline, links, lists, quote). Mail is sent as HTML plus a plain-text version.
  - On desktop the composer is docked at the bottom right and can be minimized or enlarged; one composer at a time. On tablets and phones it's full screen and part of the URL, so Back closes it and saves the draft. Replies use the same window.
  - Shortcuts: `c` compose, `r` reply, `Shift+R` reply all (`a` stays archive), `f` forward, `Ctrl/⌘+Enter` send.
  - Drafts save to the provider's Drafts about 2 s after typing stops and on close, never to browser storage.
  - Sending waits 30 s with "Undo" and "Send now". Leaving the page meanwhile asks first; a mail that didn't go out stays a draft.
  - Replies and forwards keep the original as-is (sanitized, collapsed, removable) inside Gmail's quote marker. Forwards include the original's attachments.
  - Address suggestions come from Google Contacts (People API: contacts and "other contacts"), with recent mail as the fallback. This adds two read-only scopes, so accounts reconnect once, and the People API has to be enabled in Google Cloud.
- **Attachments decisions:**
  - Received attachments: images open in an in-app viewer (← / → between them, Esc closes, Download), PDFs in the browser's PDF viewer in a new tab, everything else downloads. Every attachment also has a Download button. HTML, SVG and XML files are never opened as pages, only downloaded.
  - Files get into a mail through the paperclip (file picker), by dropping them onto the composer, by pasting, or by dropping them anywhere on the app while no composer is open (that starts a new mail).
  - Images dropped or pasted into the text are inline, like Gmail; other files, and images dropped elsewhere on the composer, are attachments.
  - At most 25 MB of attachments per mail (Gmail's limit, inline images included), with a clear message beyond that. Files are saved with the draft; drafts with more than 1 MB of files save every 30 s. Large mails use Gmail's resumable upload.
- **Live updates decisions:**
  - Every connected account is checked for changes every 60 s while the app is in front and every 5 min in the background, and immediately when the tab comes back or the network returns. Gmail uses its history API, behind a provider-neutral `changesSince(token)`.
  - Changes are applied to cached lists, counts and the open message in place (no reloading, no jumping). A "↑ N new messages" button appears when the list is scrolled down. Open searches refresh.
  - Desktop notifications: a bar asks once; only new unread Inbox mail, only while the app isn't in front, grouped when several arrive; clicking opens the message.
  - The tab title shows the unread count of all inboxes across accounts, or "Reconnect" when Google access has run out (it can only be renewed on user interaction).
  - The demo account receives a message every couple of minutes, so this can be tried without Gmail.
- **Unsubscribe and label management decisions:**
  - Newsletters (with `List-Unsubscribe`) get an Unsubscribe button in the reader. It uses one-click (RFC 8058) when offered, else sends the unsubscribe mail, else opens the sender's page. It can't be undone, so it always asks first (Cancel is the default).
  - The production CSP allows `connect-src https:` so one-click requests can reach the sender's server. Rationale: remote images may already load from anywhere once allowed, so this barely widens what the app can reach.
  - Labels: "Create label 'X'" in the Labels and Move pickers (creates and applies), "New label" in the tree, a ⋯ menu on labels in the tree (button on the selected label, right-click, long-press) and a "Manage labels" list that includes hidden labels.
  - Rename, colour (the provider's palette), parent and "show in folder list" are editable and undoable; renaming a parent renames its sublabels. Deleting a label asks for confirmation. System mailboxes can't be edited.
- **Theme decisions:**
  - A System / Light / Dark switch: three small icon buttons next to "action0" at the top left, the current one highlighted. System is the default and follows the OS.
  - The choice is a per-browser setting (localStorage), applied before the first paint so there's no white flash. Native controls (scrollbars, dropdowns) and the phone's address bar follow it.
  - HTML mail keeps its own design (light) in dark mode; plain-text mail follows the theme. No keyboard shortcut.
- **Settings decisions:**
  - A ⚙ button next to the theme switch opens Settings: a large dialog on desktop, full screen on phones, part of the URL so Back closes it. Changes apply immediately (no Save button). App settings are per browser (localStorage); signatures live in Gmail.
  - General: theme (also stays in the header), list density (comfortable / compact; rows stay ≥44px on touch), after archive or delete (next below / above / back to the list).
  - Reading: mark as read (immediately / after 1.5 s / only by hand), remote images (ask / always / ask but remember trusted senders, with an "Always from this sender" button; the list stays in this browser).
  - Writing: undo send (off, 5, 10, 20, 30 s; default 30); signatures per send-as address, edited in action0 and saved to Gmail (optional `gmail.settings.basic` scope, so accounts reconnect once; declined means read-only with "Allow editing"). The composer gets a From field when there are several addresses; replies use the address the original was sent to. The signature is its own block after your text and above the quote (no "--" line), sent exactly as stored in Gmail so its formatting survives; × removes it, changing From swaps it, its text is edited in Settings (which warns when the editor would drop formatting).
  - Notifications: on/off; on asks the browser, blocked explains how to unblock, off hides the bar.
  - Conversation view is its own feature next; its switch (off by default) goes into Settings then.
- **Conversation view decisions:**
  - A switch in Settings → Reading, off by default (greyed out for accounts whose provider has no conversations). On: the list shows one row per conversation (senders with count, subject, newest snippet and date; bold if anything is unread, star/paperclip if any message has one); a conversation shows wherever one of its messages is.
  - Reader: oldest first, the newest and unread messages open, older read ones collapsed to one line; your sent replies and drafts (with Edit) show in place; Trash/Spam messages are left out except in Trash/Spam. Each message has its own Reply / Reply all / Forward and star.
  - Archive, labels, move, delete, spam and read/unread act on the whole conversation (optimistic, undoable); `s` stars the newest message or unstars all; opening marks the unread messages read (per the mark-as-read setting).
  - Search returns conversations; live updates patch rows in place and append to an open conversation.
  - Keys: j/k between conversations; n/p between messages and Enter opens/closes the one at the cursor; r / Shift+R / f answer that message (the newest by default).
- **German interface decisions:**
  - The language follows the browser; Settings → General offers Automatic / English / Deutsch (per browser). `lang` on <html> follows it.
  - German text uses "du". Everything the app says is translated (buttons, menus, dialogs, settings, toasts, errors it writes itself, shortcut help, screen-reader labels); dates and numbers use the browser's formatting for the language (de-AT: "Jänner").
  - Replies and forwards in German get "Am 16.10.2026 um 20:59 schrieb Anna Berger:"; subjects keep Re:/Fwd:.
  - Not translated: shortcut keys, Gmail's own error texts, the demo's sample mails, README and code.
  - A typed English/German catalogue without a library (missing German text fails the build) and a lint rule against untranslated UI text.
- **Microsoft accounts (Exchange / Outlook through Graph) decisions:**
  - Work/school (Microsoft 365, Exchange Online) and personal (Outlook.com) accounts, one Entra app registration (SPA, "any organisation and personal accounts"). MSAL.js popup with auth code + PKCE; tokens in sessionStorage (MSAL renews silently for about 24 h, then the Reconnect bar). The wizard shows the Entra checklist and takes the client ID (stored per browser; `VITE_MICROSOFT_CLIENT_ID` takes precedence).
  - Parity with Gmail except labels: folder tree with roles (Outlook's internal folders hidden), a Flagged view (the star is Outlook's flag), search, archive, read/unread, move, delete, spam, delete forever, empty, compose/drafts/attachments, People suggestions, unsubscribe, live updates. Undo puts mail back into the folder it came from.
  - Signatures for Microsoft accounts are edited in action0 and stored per browser (Graph can't read Outlook's). From shows only the account's address (Graph can't list aliases).
  - Folder management is included, reusing the label menus in folder wording (create, rename, move, delete; no colours or hiding). Deleting a folder moves it and its mail to Deleted Items.
  - System folders of Microsoft accounts use Outlook's names in both languages (Deleted Items / Gelöschte Elemente, Junk Email, Sent Items, Flagged / Gekennzeichnet), so the tree matches Outlook and the folder texts.
  - Later, as separate features: conversation view for Microsoft accounts, Outlook categories as labels, Focused/Other.
- **Conversation view for Microsoft accounts decisions:**
  - The existing Settings → Reading switch (one for all accounts, per browser) now covers Microsoft accounts. Conversations are Outlook's own (its conversation ID); list, reader, keys, search and live updates behave as for Gmail.
  - In folder accounts, archive, move, delete and spam on a conversation act on its messages in the current folder (like Outlook; sent replies stay in Sent Items); in views (Flagged, All mail) on all of its messages. Read/unread and star act on the whole conversation as before.
- **Calendar decisions:**
  - First calendar feature: view, tick/untick, event details and Accept / Maybe / Decline (in the calendar and in invitation mails). Creating and editing events is the next feature; CalDAV comes later through the apps' native side, like IMAP (no proxy); event reminders later.
  - Sources: Google Calendar API and Microsoft Graph calendars of every account, and iCal URLs (also `webcal://`) that load only when their server allows browser access (CORS), with a clear message otherwise. iCal URLs are saved in this browser with the settings (they can be secret; marked in the list, Remove offered), refreshed every 15 min.
  - Calendar access is optional per account (separate scopes/consent): mail keeps working, the calendar list offers "Allow calendar" per account; new accounts are asked when they connect.
  - A Mail | Calendar switch at the top left, part of the URL (Back works); `g c` / `g i`. Left column: small month, calendars grouped by account with colour and checkbox (remembered per browser); drawer on phones and tablets.
  - Views: week (time grid + all-day row), month and agenda on desktop; day and agenda on phones. Today (`t`), ←/→ or j/k, `w`/`m`/`d`/`a`. Locale week start, local time zone, repeating events expanded, overlaps side by side.
  - Event details (panel on desktop, own screen on phones) with sanitized description, meeting link, organizer and attendees' answers. RSVP is optimistic with undo; invitation mails show the same buttons and whether the time clashes.
  - The demo account gets a sample calendar and an invitation mail. Calendars refresh every 5 min, on tab return and after own changes; events are cached like mail lists (sessionStorage, short TTL).
- **Creating and editing events decisions:**
  - Your own events (you organize them, or there's no organizer) in writable calendars can be created, edited and deleted; invitations from others keep only the answer buttons; iCal and read-only calendars stay read-only. Fields: title, all-day, start/end (moving the start keeps the length), calendar (any writable one; the last used is remembered; fixed for existing events), location, video call (Google Meet / Teams where the calendar allows it), guests (address suggestions as in mail), repeat, description (the mail rich-text editor). New events use the browser's time zone; edited ones keep theirs. Reminders, colours, busy/free and attachments come later.
  - Creating always opens the full editor (panel on desktop, over the calendar on tablets, own screen on phones; part of the URL, Back cancels and asks when there are changes): from a click or a drag across empty time in day/week view, a day in month view (all-day), `c` or "New event". A ghost block marks the time meanwhile. Keys: `c` new, `e` edit, Delete, Ctrl/⌘+Enter save, Esc cancel.
  - Dragging moves events (15-min snap, across days) and the bottom edge changes their length; month view drags to another day. Works with the mouse and on touch (long press lifts the event, a handle resizes, the grid scrolls at its edges, letting go outside cancels; long press on empty time picks a range for a new event).
  - Repeats: daily, every weekday, weekly on that day, monthly on that date, yearly; ending never or on a date. Changing or deleting an occurrence asks "This event / This and following / All events"; "this and following" splits the series (the old one ends, a new one starts; one-off changes after that point are lost, and the question says so). Rules action0 can't show stay as they are, shown as "Custom".
  - Guests: on Google calendars every change to an event with guests asks "Send update to guests?" (Send / Don't send / Cancel). Microsoft always notifies guests, so the editor and Delete say "Guests will be notified" instead.
  - Every change is optimistic with an undo toast and `z`. Undoing a change to an event with guests asks "Notify guests?" again (Google). Deleting a Microsoft meeting with guests asks first and can't be undone (bringing it back would be a new invitation).
- **Desktop app (Tauri) decisions:**
  - action0 also ships as a Tauri 2 desktop app (Linux, Windows, macOS) with the same React UI; the static web app stays as it is (Gmail and Microsoft only). The app is the only home for IMAP and CalDAV (separate features next); no proxy. Android/iOS come later as their own feature. Rationale: one self-contained solution, a path to mobile, small and locked down by default.
  - Sign-in in the app goes through the system browser (Google blocks embedded web views): auth code + PKCE with a loopback redirect, a "Desktop app" OAuth client for Google and a "Mobile and desktop applications" platform on the Entra app. Token exchange and refresh happen in Rust. Refresh tokens are kept only in the OS keychain (never in the UI's storage); the UI gets short-lived access tokens in memory. The app stays signed in across restarts.
  - In the app, provider requests go through the native side, so CORS doesn't apply (iCal from any server works; groundwork for CalDAV).
  - Desktop behaviour: external links open in the default browser, attachments save through the system dialog, file drops still reach the composer, window size/position remembered, one instance.
  - Extras: native notifications with the unread count on the dock/taskbar where supported (always in the tray tooltip); a tray icon (closing the window keeps action0 checking mail in the tray, first close says so; Settings: keep running in the tray / quit); start with the system (off by default, starts hidden in the tray); `mailto:` handler (fills a new mail, from the account used last, in the running instance).
  - Releases: a `v…` tag makes CI build installers (Linux AppImage/deb/rpm, Windows, macOS) into a GitHub Release; the app checks for signed updates on start and daily and asks before installing. OS code signing later. The protected `check` job also checks the Rust code.
- **Event reminders decisions:**
  - Reminders are the events' own, as stored at the provider (Google's per-calendar defaults included; Outlook's one reminder per event; iCal alarms). Events without one don't remind. Only ticked calendars; never declined or cancelled events. A background list of upcoming events (refreshed with the calendars) finds them regardless of the view.
  - A due reminder shows as a system notification (click opens the event) and in an in-app reminders panel (bottom left) with Join meeting, Open, Snooze (5 min, 10 min, 1 h, until it starts) and Dismiss. Reminders missed while closed show in the panel (no late notification) until the event ends. The web app reminds only while open; the desktop app also from the tray; phones in-app only. Settings → Notifications: "Event reminders" on/off (on by default).
  - Microsoft reminders come from Outlook's reminder list, and Snooze/Dismiss sync with Outlook (all devices). Google and iCal: snooze/dismiss kept on this device (browser storage, pruned after the event).
  - The event editor gets a Reminders row (presets for timed and all-day events); Google up to 5, Microsoft 1; new events start with the calendar's default. Changes are undoable like other edits. Sound and email reminders aren't part of it.
- **All inboxes decisions:**
  - An "All inboxes" entry at the top of the left column (only with 2+ accounts; combined unread count; `g u`) lists every account's Inbox merged by date, in either order and in conversation view. With 2+ accounts the app starts there. Only this combined view for now; the merged list works by mailbox role so others (Starred, Sent, Drafts) can follow cheaply.
  - Each account gets an automatic colour: a thin bar at the row's left edge in All inboxes, the same colour next to the account in the tree, and the reader names the account.
  - Reader, reply, forward and attachments use the message's account. Archive, read/unread, star, delete and spam work on selections across accounts as one undoable action; Move/Labels (pickers and drag and drop) work within one account and explain otherwise. `g i`/`g s`/… go to that mailbox of the focused message's account.
  - Search in All inboxes searches every account's Inbox ("Everywhere": every whole account), merged by date. An account that needs reconnecting is noted at the top; the others still show.
  - The composer's From lists every account's addresses (everywhere, not only in All inboxes). New mail in All inboxes starts from the account used last (inside one account's mailboxes from that account); switching to another account moves the draft (saved there, deleted in the old one, files kept) and swaps the signature.
- **Outlook categories decisions:**
  - Categories of Microsoft accounts are labels in action0's model (several per message), next to the folders. A "Categories" group under the account's folders lists them in their Outlook colour with unread counts; clicking one lists the mail with it from every folder except Deleted Items and Junk.
  - `l` (worded "Categories" for Microsoft) applies them like labels (apply on close, undoable, "Create category 'X'"); `v` stays folders only. Dragging a message onto a category adds it and the message stays in its folder. The reader shows them as coloured chips; list rows don't show labels or categories.
  - Management (⋯ menu, "Manage categories"): create with one of Outlook's 25 colours, change colour (undoable), delete (asks; mail keeps the name without colour, like Outlook). No rename: Graph can't rename categories, so the menu says so.
  - Conversations show the categories of all their messages; applying one tags every message. Search inside a category searches the account and keeps matches with it. Changes made in Outlook show up with live updates.
  - Needs `MailboxSettings.ReadWrite` (the category list), so Microsoft accounts reconnect once. The work demo account gets categories.
- **Reader toolbar decisions:** the message and conversation toolbars show as many buttons as fit (measured, follows resizing) and put the rest into a ⋯ More menu (icon, name, shortcut; ≥44px rows; keyboard). Back, Archive and Delete (in Trash/Spam: Restore / Not spam and Delete forever) always stay. The others move into ⋯ in this order: Forward, Reply all, Spam, Labels, Move, Reply, Star, Read/unread; on phones Reply, Reply all and Forward go first (the big buttons below the mail do the same). The list's selection bar keeps wrapping.
- **Developer documentation decisions:** a `docs/` folder (index, architecture, domain model, providers, decisions, development, testing, building and deploying, releasing, desktop app, security), written from the code for new contributors, linked from the README. The README stays the entry point with features and setup; its Architecture section is a summary pointing to `docs/architecture.md`. This decisions log stays authoritative; `docs/decisions.md` explains the reasoning.
- **Error and keychain texts decisions:** an Outlook upload that fails at its first chunk says the upload server didn't answer (files up to 3 MB always work); one that fails later says the connection dropped and the next save retries. Without an OS keychain the desktop app says so in Settings → App (with the Linux hint) and the "Connected …" toast adds "until you quit".
- **Release checks decisions:** before any installer is built, the release workflow checks that the tag equals the version in `package.json`, `src-tauri/Cargo.toml` and `Cargo.lock`, that the tagged commit is on `main`, and runs CI's `check` job (reused, not copied).
- **Cleanup decisions:** message ids stay stable across moves and label changes; a provider whose native ids change (IMAP UIDs) keeps a stable one itself (RFC 8474 `EMAILID` or its own mapping), so `MutationResult` carries no id map. The unused `editSignatures` capability and the unused `core:window:allow-hide` permission are gone.
- **Outlook forwards decisions:** forwards are created with Graph's `createForward` (Outlook records them as forwarded, not replied) and reuse the original's attachments Outlook copies into the draft instead of uploading them again; replies keep `createReply`.
- **Context menu decisions:**
  - Right-click, long press on touch, or Menu / Shift+F10 opens a context menu (a popup at the pointer; a bottom sheet on phones); Shift+right-click keeps the browser's menu. Entries follow capabilities, changes are undoable, destructive ones ask.
  - Message and conversation rows: (touch) Select, Open, Open in a new tab (web), Reply, Reply all, Forward, Archive, Delete, Report spam (Trash/Spam: Restore / Not spam, Delete forever), Move to…, Labels/Categories…, Star, Read/unread, Mail from <sender>, Copy sender address, and Show original once that exists. A long press now opens this menu (replacing "long-press starts multi-select"; Select is its first entry). On a selected row the menu acts on the whole selection; on any other row on that row only, leaving the selection.
  - Tree: Open in a new tab (web), Mark all as read (undoable; new provider `markAllRead`), Empty Trash/Spam, New label/folder inside, and for your own mailboxes the existing entries.
  - Reader: a message's header or folded line: Reply, Reply all, Forward, Star, Mark unread, Archive, Delete, Move, Labels, Copy sender address, Mail from <sender> (the mail body keeps the browser's menu).
  - Calendar events: Open, Edit, Delete, Join meeting, Copy link, Accept / Maybe / Decline for invitations (verbs, since the menu has no "Going?" heading; the current answer is checked); a long press that doesn't move opens the menu, one that moves drags.
- **Show original decisions:**
  - Any message's headers and raw source, from the reader's ⋯ More menu, the message context menus (reader and single list rows; a conversation row means its newest message) and Ctrl/⌘+U (like Thunderbird; the composer keeps Ctrl+U for underline). Only for providers with the `rawSource` capability (Gmail, Outlook, demo; IMAP later).
  - Opens in the app: a large dialog on desktop, its own screen on phones, part of the URL so Back/Esc close it. Fetched when opened (`getRawMessage`), kept in memory only, never in browser storage; shown as plain text only.
  - Contents: a summary (Message-ID, date, From/To/Cc/Subject decoded, SPF/DKIM/DMARC badges from the topmost Authentication-Results only, since lower ones could be forged; delivery time), every header in order with a filter, the delivery path (each Received hop and its delay), and the source. Download (.eml; save dialog in the desktop app) and Copy always give the complete original.
  - Large mails: encoded parts over 100 KB show as one line (name, type, size) so the view stays fast.
- **Android app decisions:**
  - The Tauri 2 desktop project gets an Android target: the same React UI in its phone layout and the same Rust side (networking, account vault; IMAP/CalDAV later). iOS follows as its own feature once there's an Apple Developer account (macOS CI, TestFlight). Desktop-only parts (tray, autostart, self-updater, single instance, window state) are off on phones.
  - Sign-in never in an embedded web view. Google on Android uses Google Play services (`AuthorizationClient`, a small Kotlin plugin): access tokens are renewed silently, no Google refresh token on the phone; phones without Play services can't add Google accounts. Microsoft uses Custom Tabs with auth code + PKCE and the `msauth://<package>/<signature hash>` redirect on the same Entra app; its refresh token stays in the vault, whose key moves into the Android Keystore.
  - Phone integration: Android Back follows the URL; attachments open in other apps and are saved/shared through the share sheet; `mailto:` and "Share → action0" start a new mail; notifications for new Inbox mail and the unread badge where the launcher supports it; event reminders stay in-app.
  - Background checks are best effort without a server: an Android WorkManager job (about every 15 min or less often, as the system allows) calls a small Rust check for new Inbox mail (Gmail history, Graph delta) and notifies; the full app updates on opening. Checks while open as today.
  - Distribution: a signed APK in the GitHub Release (built on Linux CI from the `v…` tag; key in secrets), and the app says when a newer one is out. Google Play later as its own step. Known limits go into the README: Google's restricted-scope verification for public releases, Microsoft tenants that require managed devices (Intune broker) not supported yet, sideloading verification from 2027.
- **Spell checker decisions:**
  - The composer uses each platform's own spell checker; action0 turns it on where it's off and ships no dictionaries. Rationale: small, and it uses the system's dictionaries and personal word lists. No grammar, no check before sending.
  - Linux app: WebKitGTK checking with all chosen languages at once, from the hunspell dictionaries installed on the system (chosen in Settings, default from the system languages); suggestions in WebKitGTK's menu. macOS app: turned on (apps have it off by default), language detected by macOS. Windows app: Windows' display language (WebView2 offers no way to add more). Android: turned on explicitly; tapping an underlined word shows Android's suggestions. Web: the browser's checker and languages.
  - Settings → Writing → Spelling: on/off (on by default; mail body, subject, signatures, event title and description); the language list in the Linux app, elsewhere a note on where the languages are set.
- **AI assistance decisions:**
  - Services: Claude, OpenAI and Gemini with the user's API key; OpenRouter by signing in (PKCE, gives a key billed to the user's credit); Ollama, LM Studio and any other OpenAI-compatible server by URL (and key). Sign in with ChatGPT (the user's Go/Plus/Pro plan) in the desktop app through OpenAI's loopback sign-in, tokens only in the vault, with OpenAI's required notes ("Continue with ChatGPT", a one-time plan note, "Using ChatGPT plan · Manage usage"); on Android only if the same sign-in works there; never in the web app (OpenAI's rules). Copilot has no usable API (GitHub Models retired; Microsoft 365 Copilot's Chat API can't write text). Several services can be set up; every AI panel and field has a service/model picker (models from the service's own list, filterable; the last choice remembered per browser).
  - Settings → AI assistant: add (key, sign-in or URL; Test loads the models) and remove services, a privacy note per service (Gemini's free tier may train on input). Web: keys for the session, or in localStorage when "Remember in this browser" is ticked for that service; apps: keys in the vault (a second encrypted file with the same keychain key). No AI buttons anywhere until a service is set up.
  - Reader: one AI panel above the mail (above the thread in conversation view, covering the whole conversation). Summarize (`b`, a toolbar button that is the first to move into ⋯, the ⋯ and context menus) streams a summary with Stop, Copy, Try again, Close; a question field below keeps a short chat while the mail is open (`q` focuses it); Reply with AI opens a reply with the composer's AI field. Answers in the app's language.
  - Composer: ✨ in the editor toolbar or Ctrl/⌘+J opens an instruction field above the editor with quick actions (Shorter, More formal, Friendlier, Fix spelling & grammar, Translate to…). Empty draft: writes the mail (replies from the original); selection: rewrites it; otherwise applies to the whole draft. The text goes straight into the editor as it streams (Stop, Try again, Undo; Ctrl+Z; typing on keeps it); signature and quote are never touched. Replies and rewrites in the language of the mail or draft unless the instruction says otherwise.
  - Mail goes to the AI only on a click, as plain text (From, To, Cc, date, subject, text; no attachments, images or hidden HTML); long threads are cut to the newest messages and the panel says so. A one-time note per service says what's sent where. Answers stay in memory only. The AI has no actions, and its output is shown and inserted as plain text, never HTML. A demo AI with canned answers. Everything ships in one PR.
- **IMAP/SMTP decisions:**
  - "Other mail server" accounts in the desktop and Android apps (the web app says they're app-only), done in Rust (`async-imap`, `mail-parser`, a small own SMTP client, because `lettre` can't use action0's TLS checks and trusted certificates) behind the provider contract; new mail is built by the existing `buildMessage`. No mail on disk: everything loads from the server, cached in memory only.
  - Adding: the address, then the settings found like Thunderbird (the provider's autoconfig, Mozilla's ISPDB, which learns only the domain, then MX), shown and editable; typing them in always works. Gmail and Microsoft addresses are offered their own account types. Password or app password, with links to known providers' app-password pages. Only TLS or required STARTTLS. An untrusted certificate can be trusted once while adding the account, for that account only and revocably; a different one later is refused. Password and settings live in the native vault; a password that stops working shows Reconnect.
  - Yahoo/AOL OAuth (XOAUTH2/OAUTHBEARER) is built now with a configurable client ID, like Google's setup (Yahoo approves mail registrations by hand); otherwise app passwords.
  - Parity with Outlook accounts plus conversations: special-use roles (or names, German ones included), a Flagged view, read/unread, star (IMAP's flag), move, archive (creates "Archive" if there's none), Trash, Junk, delete forever, empty, mark all read; folder management (deleting a folder moves it into Trash, like Thunderbird); server search with `from:`, `to:`, `subject:`, `is:unread`, `is:starred` and words ("Everywhere": all folders but Trash and Junk); sending over SMTP with a copy in Sent, drafts in Drafts, the server's size limit, signatures kept in the app, From = the account's address, suggestions from recent mail; unsubscribe, show original, All inboxes. Invitations show without answer buttons until CalDAV.
  - Conversations from Message-ID / In-Reply-To / References (or the server's thread ids); opening one also finds the replies in Sent and messages in Archive.
  - New mail: checks like the other accounts (CONDSTORE/QRESYNC where the server has them), IDLE on the Inbox in the desktop app, and Android's background check covers IMAP. Stable message ids from the server (EMAILID, X-GM-MSGID) where it has them, else tracked by action0 while it runs. Everything ships in one PR.
- **More From addresses decisions:**
  - IMAP and Microsoft accounts get extra From addresses, kept in the app like their signatures (IMAP can't list aliases; Graph can't either). Gmail keeps its own send-as list.
  - Settings → Writing lists each account's addresses with name, address, an optional Reply-To, "Bcc to myself" and its signature; add, edit (name, Reply-To, Bcc; the address itself is fixed once added), remove (not the account's own) and make default. The composer's From list ends with "Add an address…", which opens that place.
  - Choosing an address sets its Reply-To header and puts it into Bcc when "Bcc to myself" is on (visible, removable), besides its signature.
  - Replies go out from the address the mail was sent to: a set-up one, a `+tag` of one of yours, or any address at a domain the user marked as catch-all for that account (opt-in per domain, so public domains like gmx.at never count), with the default address's name, marked "not set up" in From with one-click "Add".
  - IMAP sends with the chosen address as the SMTP sender, Microsoft with the message's From; a server that refuses shows its reason. No separate SMTP server per address.
- **CalDAV calendars decisions:**
  - Mail server (IMAP) accounts get their CalDAV calendars, and calendar-only CalDAV servers (e.g. Nextcloud, Radicale) can be added like an iCal subscription (Add calendar → CalDAV server); desktop and Android apps only (CalDAV servers don't allow browser access; the web app says so).
  - Full parity with Google/Microsoft calendars: views, details, create/edit/delete own events (no video-call field), drag/resize, series scopes, undo, VALARM reminders (snooze/dismiss on this device), guests, Accept/Maybe/Decline in the calendar and in IMAP invitation mails. Not included: tasks, creating/sharing calendars, free/busy, CardDAV.
  - Server found like Thunderbird/iOS (known providers, DNS SRV on desktop, `/.well-known/caldav`, the mail host), editable. New mail server accounts are asked while connecting; existing ones get "Set up calendar" in the calendar list. Same login as the mail by default, a separate one possible; Rust adds the password only for that account's calendar server (the UI never sees it) and applies its trusted certificate (an untrusted one can be trusted once).
  - CalDAV logic in TypeScript (reusing the iCal parsing and recurrence code) over native requests; sync by the server's change list (sync-collection) or ETags; writes with If-Match, a conflict reloads and says so.
  - Servers that schedule themselves (RFC 6638) send invitations, updates and replies ("Guests will be notified"); otherwise action0 sends them as iMIP mails through the account's SMTP and asks first like Google (Send / Don't send / Cancel). Calendar-only servers without scheduling send through the mail account whose address is the organizer's or attendee's; without one the editor says guests won't be notified.
  - Answering an invitation mail whose event isn't in a calendar yet puts it into the account's default calendar (the one used last for new events, else the first writable) with the answer.
- **CardDAV contacts decisions:**
  - Address suggestions (composer and event guests) from CardDAV address books, desktop and Android apps only. Found with the calendar server's login (same principal's `addressbook-home-set`, or the provider's own contacts host from the known-providers list); accounts that already have a calendar server get them on the next start, no new question.
  - A mail server account uses its own server's address book; accounts without contacts of their own (other IMAP accounts) also get calendar-only servers' address books. Gmail and Microsoft keep theirs.
  - Suggestions: address book matches first, then people from recent mail who aren't in it. Address books load once per run, then only changes; kept in memory only; vCard 3.0/4.0 read with ical.js; searched locally (name, nickname, organization, address; one row per address).
  - Suggestions only: no editing, no contacts view, no photos.
- **Installable web app (PWA) decisions:**
  - The web app installs like an app (Chrome, Edge, Android, iOS/iPadOS Safari "Add to Home Screen", Safari on the Mac "Add to Dock"): manifest with icons from the app icon, a "New mail" shortcut, theme colours. Never in the Tauri apps, which have all of this natively.
  - A small service worker of our own (no Workbox), production builds only: keeps only the app's own files (list made at build time) so it starts offline and says so; never API answers or mail. A new version shows "A new version of action0 is ready" with Reload (nothing reloads by itself; otherwise it's used from the next start).
  - The installed app also gets: the unread count on the app icon (Badging API), the new-mail notifications on phones through the service worker (open or in the background; tapping opens the message), "Use action0 for email links" in Settings (`registerProtocolHandler`, plus `protocol_handlers` in the manifest), and "Share → action0" on Android (share target: text, link and files start a new mail).
  - Installing is offered in Settings ("Install action0", with Safari's steps where there's no button) and once in a bar on phones; the browser's own install icon works too.
- **Mail filters and automatic replies decisions:**
  - Gmail filters, Outlook inbox rules and Sieve (ManageSieve; desktop and Android apps, where the server offers it) in a new Settings → Filters section (account picker with 2+ accounts): filters with a summary, on/off, edit, delete, reorder where order matters (Outlook, Sieve; drag plus ↑/↓). "Filter mail like this" (reader ⋯ and context menus) opens the editor with the sender as From.
  - Editor (dialog; full screen on phones; part of the URL): conditions From, To/Cc, Subject, Has the words, Doesn't have, Has attachment, Size, all must match, several values per field match any; actions in each provider's words and only what it supports (Gmail: Skip the Inbox, Mark as read, Star, Apply labels, Forward to, Delete, Never send to Spam; Outlook: Move to folder, Categorize, Mark as read, Forward to, Delete, Stop processing more rules; Sieve: Move to folder, Mark as read, Star, Forward to with a copy, Delete to Trash, Stop). Outlook and Sieve rules have names.
  - Saving offers "Also apply to N matching messages" (Gmail: everywhere but Trash/Spam; Outlook and Sieve: the Inbox; the newest 1,000 at most): action0 applies the actions itself as one undoable action; never forwarding.
  - Forwarding: Gmail only to forwarding addresses verified in Gmail (listed, with a link to Gmail's page); Outlook to any address (noting that tenants may block external forwarding); Sieve `redirect :copy`.
  - Rules made elsewhere stay as they are: the parts action0 shows are editable, the rest is kept ("and more"); Sieve code action0 can't read stays byte-for-byte and shows as "Custom rule" (on/off, delete).
  - Automatic replies are included: on/off, optional start and end, subject (not Outlook), message (Sieve gets plain text); Gmail "only my contacts"; Outlook work accounts inside/outside messages and audience; Sieve `vacation` with the account's addresses. While they're on, a notice above the message list says so with Turn off.
  - Gmail changes need the optional `gmail.settings.basic` scope (read-only with "Allow editing" without it); Gmail can't edit filters, so a new version is created before the old one is deleted. Microsoft uses `MailboxSettings.ReadWrite` (no reconnect).
  - Sieve: a small Rust ManageSieve client like the SMTP one (STARTTLS, the mail login and trusted certificate); server from known providers, else the IMAP host on 4190, else "Use another server". action0 edits the active script in place with Roundcube's `# rule:[name]` markers (creates and activates "action0" if none), re-reads before writing and reloads on conflict.
  - Every change is optimistic with an undo toast and `z`. Demo accounts get filters and an automatic reply.
- **Contacts decisions:**
  - Google Contacts (People API), Outlook contacts (Graph contacts and contact folders) and CardDAV address books (desktop and Android apps; the web app says they're app-only) can be viewed and edited. Mail server accounts without a CardDAV server get "Set up calendar and contacts" (the calendar server flow). Google reads with today's scope and asks for `contacts` on the first change ("Allow editing", read-only if declined); Microsoft accounts get "Allow contacts" (`Contacts.ReadWrite`; new accounts asked while connecting, like the calendar). No reconnect.
  - A third part of the app, Mail | Calendar | Contacts (`#/contacts/…`, Back works, `g p`): left column "All contacts" (2+ accounts; merged by name with the account colour bar), then each account's address books (Outlook contact folders, CardDAV address books), groups (Google labels, Outlook categories, vCard categories) and Google's "Other contacts" (read-only, "Add to contacts"); middle the list (by name, letter headings, `/` search, multi-select like mail); right the contact (the provider's own photo, never a foreign URL, else coloured initials; Write mail and Copy per address, `tel:` links, Show mail, Edit, Delete, context menu). Drawer on tablets, one pane at a time on phones.
  - Editor (dialog; full screen on phones; part of the URL; `c` new, `e` edit, Ctrl/⌘+Enter, Esc asks when changed): first/middle/last name, nickname, emails, phones, company/job title/department, postal addresses, birthday, websites, notes, with home/work/other types; groups assigned and created from a picker (renaming/deleting groups later). Fields action0 doesn't show are kept; provider limits respected. New contacts go into the address book used last. Photos are shown, changing them comes later.
  - Mail link both ways: senders and recipients in the reader (and message context menus) get "Add to contacts" (pre-filled) or "Show contact"; contacts get Write mail and Show mail (searches the account's mail from/to them).
  - Every change is optimistic with an undo toast and `z`; deleting is undone by recreating (CardDAV byte for byte; Google/Outlook a new contact with the same fields, groups and photo).
  - vCard files: export a contact, the selection, a group or an address book as one .vcf (vCard 3.0 with photos; CardDAV as stored; download, save dialog, share sheet on Android). Import (menus or dropping a .vcf onto the contacts part; vCard 2.1/3.0/4.0) with a preview (count, names, target address book, what the provider can't store), a progress bar and one undo for all; contacts that already exist there (same email or phone) are skipped by default, or merged into the existing one (adds, never overwrites) or imported as new.
  - Duplicates: "Find duplicates" per account (same email, phone or full name, saying which), each with a preview of the merged contact, Merge and Merge all; selecting 2+ contacts of one account offers Merge. Merging keeps every value once, combines groups, joins notes, takes name/company/photo from the most complete contact (where the result stays) and deletes the others; undoable. Within one account only.
  - Contacts are kept in memory only (loaded when the contacts part opens, refreshed every 5 min and on tab return, sync tokens where available). Demo accounts get sample contacts, groups, duplicates and Other contacts. Everything ships in one PR.
- **Combined views decisions:**
  - With 2+ accounts, combined Starred, Sent and Drafts join All inboxes: an "All accounts" group at the top of the left column (collapsible, remembered per browser) with All inboxes (unread count), Starred, Sent and Drafts (draft count). "Starred" in every mix of accounts (Outlook's and IMAP's flags count; German "Markiert"). Not drop targets.
  - They behave like All inboxes: each account's mailbox of that kind merged by date (accounts without one left out), colour bars, either order, conversation view (not in Drafts), actions across accounts as one undoable action (Move/Labels within one account), search in each account's mailbox ("Everywhere": every whole account), live updates, reconnect note. Sent and Drafts show recipients; a draft opens in the composer from its own account.
  - In a combined view `g i` / `g s` / `g d` stay combined (inside an account they go to its mailbox, as before); `g u` stays All inboxes; no key for Starred. All inboxes keeps `#/all/<account>/<inbox>`; the others are `#/all/<flagged|sent|drafts>/<account>/<mailbox>` (the kind in the URL, so list keys and the search field can tell the views apart without loading mailboxes).
- **Contact groups and photos decisions:**
  - Groups in the contacts' left column get a ⋯ menu (right-click, long press): Rename, Delete, and Colour for Outlook categories; each account gets "New group". Google labels rename and delete; Outlook categories change colour and delete, and Rename says Outlook can't (like mail categories); CardDAV categories live in the cards, so renaming or deleting rewrites every contact that has it (with progress). Deleting a group keeps its contacts (Outlook: they keep the name without colour). Every change is optimistic with undo (a deleted Google label comes back as a new one with the same members).
  - Photos are changed in the contact editor: Change photo (file picker, or an image dropped on the avatar) opens a simple square crop (drag to move, slider/wheel/pinch to zoom, keyboard too), then Use; Remove photo. Stored as JPEG of at most 512 px, saved and undone with the contact's Save. Google `updateContactPhoto`/`deleteContactPhoto`, Outlook `photo/$value` on work accounts only and never removed (Graph can't delete contact photos, nor change them on personal accounts), CardDAV the card's `PHOTO`.
- **Print and save as PDF decisions:**
  - Print a message, or in conversation view the whole conversation (oldest first; one message from its own menu), from the reader's ⋯ More menu, the message context menus and Ctrl/⌘+P (instead of the browser printing the app's screen). A clean layout: subject, each message's From/To/Cc/Date, its text (the reader's sanitized HTML, inline images, plain text as text) and its attachments' names; remote images only where they're allowed on screen (that message, or a trusted sender).
  - Saving as PDF goes through each platform's print dialog (browsers' Save as PDF, Windows Print to PDF, macOS PDF button, Linux Print to File, Android's print service with Save as PDF); no separate Save as PDF command. The print layout is built in the page (shown only when printing, the mail isolated in a shadow root); web, Windows and Linux use `window.print()`, the macOS app the webview's native print panel (`shell_print`), Android its print service through the Kotlin plugin; those two give no sign when they close, so the layout stays until the user is back in the page.
- **Templates decisions:**
  - Templates are saved texts (name, optional subject, formatted text like the composer's), for all accounts or one, kept in the app per browser like the Outlook/IMAP signatures (the apps' own storage there); not shared between devices.
  - The composer's Templates button or Ctrl/⌘+Shift+E (browsers keep Ctrl+Shift+T for reopening tabs) opens a searchable picker; the chosen text goes in at the cursor (undoable with Ctrl+Z, never touching the signature or the quote) and its subject fills an empty subject only. "Save as template" in the composer makes one from the current text and subject. Settings → Writing → Templates lists them: add, edit (the signatures' editor), rename, delete, reorder.
  - Placeholders {first name} and {name} (German {Vorname}, {Name}; both work in either language) are filled from the first To recipient: the contact's given name and name where the account's contacts are loaded, else the address's display name; empty if unknown.
- **Command palette decisions:**
  - Ctrl/⌘+K (in the composer's text it keeps editing links) or a ⌘ button in the left column's header (mail, calendar, contacts) opens one search field: places (every account's mailboxes, labels and folders, the combined views, calendar views, contacts lists, Settings sections), every action that applies right now with its shortcut (the keyboard commands), palette-only actions (Add account, Theme, Manage labels, Empty Trash, Mark all as read, Filter mail like this, Find duplicates) and, always last, "Search mail for '…'" (everywhere).
  - Words match word starts without accents, in the interface language; mailboxes show their account. An empty field lists recent choices, which also rank higher; recents are kept per browser with the settings (ids of places and actions, no mail). ↑/↓, Enter, Esc; a dialog near the top on desktop, full screen on phones.
  - While typing, the section with the best match comes first (a whole name typed ranks highest; places before actions on a tie), the mail search always last. Home/End stay in the field; Page Up/Down jump. The folder column now starts at 280px so the header (icon, name, theme switch, ⌘, Settings) fits; narrower columns drop the icon, then shorten the name.
- **Send later decisions:**
  - The composer's Send gets a ▾ with Send later: presets that fit the day (tomorrow morning 08:00, tomorrow afternoon 13:00, Monday morning 08:00), the last custom time, and Pick date & time… (local time zone); Ctrl/⌘+Shift+Enter opens it. Works for new mail, replies and forwards. A toast "Scheduled for …" with Undo (`z`) reopens the mail; the undo-send countdown doesn't apply.
  - Outlook: Exchange holds the mail in the Outbox (PidTagDeferredSendTime) and sends it with action0 closed; an account where that doesn't work falls back to the Gmail/IMAP way. Gmail and IMAP (no server scheduling): the mail waits in Drafts marked with its send time, and whichever action0 is running then sends it, once (web app while a tab is open, desktop app also from the tray, Android through a background job for that time). The web app can't renew Google access without user interaction, so a tab left alone may miss the time.
  - Missed times: a Gmail/IMAP mail more than 30 minutes past its time isn't sent unasked; a bar "1 scheduled mail wasn't sent (…)" offers Send now and Open, and it stays scheduled until then.
  - A Scheduled view per account (shown while it has scheduled mail, with a count) and a combined one in the "All accounts" group: recipients, subject, send time; Send now, Change time, Edit (the composer; sending schedules again), Cancel (back to Drafts, undoable), also in context menus and the command palette. Outlook's Change time and Edit take the mail out of the Outbox first. Scheduled drafts show a clock and their time in Drafts. Demo accounts support it (the work demo like Exchange). Snooze and recurring mail aren't part of it.
- **Snooze decisions:**
  - `h` (b stays the AI summary), a Snooze button (reader toolbar, selection bar) and the context menus offer Later today (in 3 h, before 18:00), Tomorrow morning 08:00, This weekend (Sat 08:00, Mon–Fri), Next week (Mon 08:00), the time picked last, and Pick date & time… (local time). One mail, a selection or a conversation, from any mailbox, across accounts in combined views; optimistic, with an undo toast and `z`.
  - None of the providers' APIs can snooze, so action0 does it: the mail moves into a Snoozed label (Gmail) or folder (Outlook, IMAP), created on first use, and its return time is kept on the mail (Gmail: a hidden label per return time, removed once empty; Outlook: an extended property of action0's own; IMAP: a keyword), so every action0 knows it. Gmail's own snoozed mail isn't visible to the API.
  - At its time the first action0 that runs puts it back into the Inbox, unread, and marks it "back from snooze": web and desktop apps on time while running (desktop also from the tray), otherwise at the next start; the Android app also from its background check. A notification says "Back from snooze: …" (with the notifications setting). In action0 it shows at the top of the Inbox with a "Back from snooze" tag until it's opened, archived or moved (providers keep its original date; other mail apps show it there).
  - A Snoozed view per account (shown while it has mail, with a count) and a combined one in the "All accounts" group: "Back Tue 08:00", soonest first; Unsnooze (back to the Inbox now) and Change time in a banner, the context menus and the command palette, undoable. Demo accounts support it. Reminders without moving the mail and recurring snoozes aren't part of it.
  - In the reader toolbar Snooze sits after Move: the ⋯ order becomes Forward, Reply all, Spam, Labels, Move, Snooze, Reply, Star, Read/unread.
- **Outlook Focused/Other decisions:**
  - Microsoft accounts' Inbox gets Focused | Other tabs above the list (Outlook's `inferenceClassification`; ≥44px, phones too), part of the URL so Back works; Other shows its unread count. The Inbox in the tree opens Focused; `g i` Focused, `g o` Other, both in the command palette. Dropping mail on a tab moves it once.
  - Graph can't tell whether Focused Inbox is on in Outlook: it's automatic (on when Outlook has put Inbox mail into Other), with a Focused Inbox switch per Microsoft account in Settings → Reading (per browser). Off: one Inbox as before.
  - Move to Other / Move to Focused (moves the mail, which trains Outlook) and Always move to Other / Focused (also Outlook's sender rule, plus that sender's mail already in the Inbox), in ⋯, context menus, the selection bar and the palette, for Inbox mail; optimistic and undoable (undo restores the rule as it was). Settings → Reading lists each account's sender rules (switch, remove; undoable).
  - Only Focused counts as new: notifications (web, desktop, Android background), the Inbox count in the tree, the tab title, the app badge and All inboxes take Focused mail only; Other's unread count shows on its tab.
  - Conversations sit in the tab of their newest Inbox message and move as a whole; live updates apply Outlook's reclassifications; searching the Inbox covers both tabs. The work demo gets Focused/Other. No new scope; Gmail and IMAP unchanged.
- **Container builds decisions:** `npm run container:check`, `container:linux` and `container:android` run CI's checks, the Linux bundles (AppImage, deb, rpm) and a debug-signed APK in Docker, so the host needs neither Rust, WebKitGTK nor the Android toolchain. Ubuntu 22.04 image like CI, Android through `scripts/android-setup.sh`; the source is copied into a volume per image, and only `out/` is written on the host. Test builds only (no signing keys locally); Windows, macOS and signed releases stay in CI; `app:dev` and `android:dev` stay native; CI is unchanged.
- **No lost mail decisions:**
  - A mail that couldn't be sent stays in the send bar with the reason, "Try again" and "Open", until it's sent or back in the composer; `z` only takes back mail still in its undo period.
  - Quitting the desktop app (Ctrl/⌘+Q, tray, closing the window for good) or restarting it for an update saves unsaved text as a draft without asking, and asks about mail that isn't sent yet: send now and quit, keep as draft and quit, or cancel (the default). If sending or saving fails, the app stays open. Shutting the computer down isn't covered.
  - Once an SMTP server has taken a mail it counts as sent: if the copy in Sent fails, the draft is moved there instead; if that fails too, action0 says there's no copy.
  - "Delete forever" only takes what's in the Trash or Spam being shown, never a conversation's other messages, and the question says so.
  - A part is an inline image only if the mail's HTML shows its `Content-ID`; otherwise it's a file. Attachments action0 can't show (OneDrive links in Outlook drafts) stay in the draft.
  - Switching off a Sieve rule with `elsif`/`else` wraps the whole rule in `if false { … }`, since its other branches would run otherwise.
- **Security fixes decisions:**
  - A calendar server found for an address is named, and the user agrees, before the mail password goes there. While a server is set up the login stays on its registered domain; one that leads to another domain asks first. Encryption is required; only an `http://` address the user typed and confirmed after a warning goes without.
  - A Google sign-in only counts for the account it was started for; another account's token is refused.
  - Remote content is recognised in one place for the reader and for printing (`src/security/remote.ts`, `css.ts`, `attributes.ts`), with addresses and CSS read the way browsers read them; the printout gets nodes, never HTML that's parsed again.
  - A guest's answer mail counts only for the guest who sent it, only for the occurrence it names, and never replaces a newer answer.
  - Android: no backups, neither to the cloud nor to a new phone (accounts are connected again there); files shared by other apps are taken only from other apps' `content:` addresses.
  - A login renewed while its account is signed out isn't kept, nor is the key or sign-in of an AI service that isn't added after all. AI requests don't follow redirects to another server.
  - `npm audit` and `cargo audit` are clean before a release; the updater is built without its `zip` feature.
- **Send later and snooze fixes decisions:**
  - Scheduled mail being edited isn't sent half finished: a minute before its time it becomes a normal draft and the composer says so; closing it asks (send now, new time, keep as draft; "Keep writing" is the default). Only one running action0 can know this: with the device asleep or offline, another one may send the last saved version (Gmail, IMAP).
  - Sending or waking that fails for a passing reason is tried again after 1, 2, 4, then every 8 minutes, with one toast; a refused mail shows in the bar at once with the reason. The Android background job retries ever more rarely, a day at most, and one mail's trouble never keeps the others.
  - A mail whose sending an SMTP server didn't confirm (connection lost after the whole mail) is never sent again unasked: it loses its time, stays in Drafts, and action0 says to check first.
  - A held Outlook mail goes back onto the queue whenever the composer lets go of it (another mail, quitting). If its time can't be changed, the old one is restored; if that fails too, action0 says it's only a draft now.
  - In address fields Enter and Tab take the highlighted suggestion only if it fits the text as it is; a complete typed address always wins unless another one is chosen with the arrow keys.
- **Filter fixes decisions:**
  - Editing a filter changes only what the user changed: untouched conditions and actions stay on the server as written (exact Sieve tests and comments too), and switching a Sieve rule only wraps its test; undoing an edit or a deletion puts a Sieve rule back as it was written. A value with a comma of its own is in quotes in the editor.
  - Gmail: values of several words are written in parentheses, `(summer sale) OR (black friday)`; filters saved without them show as the one value Gmail understands and aren't changed by themselves. If an edited filter's old version can't be deleted, the new one is taken back.
  - Outlook wants both an address and a text when a rule's From or To has both: a mix is therefore saved as texts (so `anna@x.com` also matches `joanna@x.com`), and rules made elsewhere that want both show the addresses and "and more".
  - "Also apply" acts on mail matching exactly the conditions being saved, found before anything is saved (nothing is saved if that search fails), looks at the newest 1,000 messages at most, and offers Undo for the finished steps if a later one fails. The IMAP search knows Gmail's `{from:a from:b}` for any of several.
  - Sieve rules keep their ids across switching, moving, editing and deleting (the provider follows them by their text). An inactive script named "action0" is never written over or switched on: the new one is called "action0 2".
- **Mail action fixes decisions:**
  - Changes of the same mail reach the provider in the order they were made (an action and its quick undo too); different mails don't wait for each other. A change that fails takes back only itself: new mail and other changes stay. Live updates that were read while a change came in between are read again.
  - Focused and Other count as the Inbox for actions on whole conversations (sent replies stay in Sent Items). A conversation that comes into a list shows as a whole; more than 25 at once reload the list. One marked unread while it's open stays unread; only mail that arrives later is marked read.
  - Gmail's Sent and Drafts can't be left: "Move to" from there adds the label, and the toast and undo say so.
  - Emptying Deleted Items (Outlook) or the Trash of mail server accounts also deletes the folders in it for good; the question says how many (Cancel stays the default).
  - A next page that fails to load is asked for once, with "Try again" at the end of the list. Outlook lists page by date, so mail archived meanwhile doesn't make the next page skip some.
  - IMAP: a change to mail another program has moved or deleted says so instead of seeming to work; lists over several folders say at their end that they hold 2,000 messages of each folder at most.
- **Calendar fixes decisions:**
  - An event that couldn't be saved isn't lost: the error toast stays (other toasts show meanwhile, then it's back) and offers "Open again", which brings the editor back with everything typed; an event deleted meanwhile comes back as a new one. Dragging keeps the plain error toast. Saving writes only what the user changed since the editor opened. Starting another event while one has unsaved changes asks first.
  - Guests' mails (CalDAV without scheduling) that can't be sent don't undo the change: a lasting toast says the guests weren't told, with "Send again" and Undo; the same for your own answers.
  - Dragging a series by days with "All events" moves every weekday along (Mon, Wed, Fri → Tue, Thu, Sat), "every weekday" too (Tue–Sat). Rules that can't move by days (the second Tuesday, the last day) say so and nothing changes. Series move by the clock in their own zone, with their left-out and extra dates.
  - "This and following" creates the new series before it ends the old one and takes it back if that fails; undo restores the old one first: something may be there twice for a moment, never missing.
  - Reminders are looked for 30 days ahead. Google's email reminders are kept and count towards its limit of five.
  - Calendars and address books on CalDAV servers keep what they know when the server is busy or its answer can't be read. Invitations to one date of someone else's series show and can be answered; mails about one date describe only that date, and updates say "Updated".
  - Opening another event replaces the open one in the history, so × always goes back to the calendar.
- **Contacts fixes decisions:**
  - Saving a contact writes only what was changed in the editor. Changes made elsewhere meanwhile are kept as well; action0 asks only when both changed the same detail (save mine, keep the others; "Keep editing" is the default). The editor stays open when the contact is deleted elsewhere, and saving creates it again.
  - Nothing half done is thrown away: contacts that were deleted stay deleted when others can't be, a merged contact stays when a duplicate can't be deleted, an import that's stopped or partly fails keeps what it did. One message names both parts, with Undo; an undo that fails halfway can be tried again and goes on with the rest.
  - A contact is saved even if its photo isn't: a lasting toast offers "Send photo again". Undo never deletes a photo because the old one couldn't be read.
  - Merging also takes over what action0 doesn't show (what a contact can have only once stays the kept contact's) and a photo if the kept contact has none (not on personal Outlook accounts, which can't change photos; on work accounts it stays after undo).
  - What an account has no room for is named before saving and before merging; merging a selection or everything asks first.
  - Imports read old files in their character set (named in the file, else Windows-1252 when it isn't UTF-8) and create only groups that are needed; groups made for a change go away when it fails or is undone.
  - "Add to contacts" says when the contacts can't be loaded instead of offering a second contact.
- **Reading, writing and AI fixes decisions:**
  - A mail's text parts belong together, in their order (text after an attachment, a list's footer), for Gmail and IMAP. Every file is listed and printed unless the text shows it as a picture; a `Content-ID` alone doesn't make it inline.
  - Heights that follow the window (`100vh`) count as a window of 600 px in the reader. Web and mail addresses in plain-text mail are links; the text shown is always the address itself.
  - A quoted mail keeps its styles, limited to the quote. An attached mail is sent as it is, or as an `.eml` file if it can't be.
  - Pasting: text wins over the picture Excel or Word put next to it; tables stay tables (thin borders, no button to make one), also in reopened drafts and templates.
  - Templates open with Ctrl/⌘+Shift+E everywhere, and placeholders are filled in the subject too. Undoing a deletion brings back just that template, at its place.
  - A composer that's no longer full screen (the window got wider) leaves the URL and stays open, so Back is for the page again.
  - An AI answer that ends early never passes for a whole one: a rewrite gives the old text back and says so; summaries, answers and new texts stay, with a note. While the AI writes, the mail can't be sent, and the draft keeps the old text. Claude may write as much as the model can, up to 64,000 tokens.
  - In AI conversations a quote is left out only if the quoted mail is part of the conversation; forwarded mail from elsewhere is always read. When the models can't be loaded, action0 says why, with "Try again".
- **Sign-in, apps and updates fixes decisions:**
  - A locked keychain doesn't cost accounts or ask each one to reconnect: one bar says so, with "Try again" and "Continue without"; on Linux a keychain that isn't up yet is asked again quietly for half a minute. Once it opens, the kept accounts are merged with those connected meanwhile, what's being written is saved as a draft, and the interface reloads.
  - A refused token is renewed once and the request repeated before "Reconnect" shows; being offline never counts as signed out. Google's popup renews only on a plain click or key press, never on a tap, Esc or a shortcut with Ctrl/⌘/Alt.
  - Several tabs of the web app: settings, templates, signatures, theme, reminder marks, account colours, accounts and client IDs apply in the other tabs at once, and each tab stores only what it changed itself. Column widths, list order and folded folders stay each tab's own; a new Google account has to be connected once per tab.
  - "Later" on a new version hides it for a day, or until a newer one is out. A check that fails says so in Settings; the bars stay quiet.
  - A new version of the web app keeps the files of the one before, so tabs that still run it go on working. A part of the app (one mail included) that can't be shown leaves the rest usable and offers "Reload"; the whole app never ends as a blank page.
  - A mail server account is connected as soon as its mail works; its calendars and contacts are offered afterwards in a dialog of its own, for the very first account too.
  - Android's background check doesn't notify about mail the app already showed.
- **Swipe actions decisions:**
  - Message list rows can be swiped sideways on any touch screen (finger only; the mouse keeps drag and drop). A coloured strip with the action's icon and name shows behind the row; past about 40% of its width, or a flick, the action runs, otherwise the row springs back. Crossing that point grows the icon and buzzes briefly where possible (Android).
  - Defaults: swipe left archives, swipe right toggles read/unread. Settings → General → Swipe actions (shown on touch devices, per browser): each direction Archive, Delete, Read/unread, Star, Snooze, Move to…, or Nothing.
  - Archive and Delete slide the row out; Read/unread and Star spring back; Snooze and Move open their sheets for that row. Same path as the context menu (optimistic, undo toast, `z`; conversations, combined views, search); actions mean what they mean in that list (Delete restores in Trash), and one that doesn't apply there doesn't swipe. Rows that stay in the list spring back (archiving in All mail or a search everywhere), rows that go slide out (removing the star in Starred); Delete in Spam moves to the Trash, like the key. The outer 20 px of the screen belong to the system's back gesture. The first ~10 px decide between swipe and scroll; swipes are off during a multi-selection; reduced motion skips the animation.
  - Not included: swiping in the reader (the mail's sandboxed frame doesn't pass touches), trackpad swipes, other lists.
- **Android widgets decisions:**
  - Two home screen widgets, both resizable. **Inbox**: name, unread count, New mail and Refresh, and the newest 25 messages (sender, subject, start of the text, time; unread bold; the account's colour bar with 2+ accounts); each widget can be set to all inboxes (the default) or one account, all mail or only unread; Outlook's split Inbox counts Focused only. **Agenda**: today and the next 30 days by day with calendar colour, time, title and place, from the ticked calendars without cancelled and declined events, and New event. No month view for now.
  - Tapping opens the message, Inbox, event or day in action0. No actions in the rows (a widget can't offer Undo, and stray taps are easy on the home screen).
  - While action0 is open, the widgets follow what it shows. Otherwise the background check (about every 15 minutes, as Android allows; it runs for the widgets even with notifications off, only while a widget exists) loads mail of every account type and the events of Google and Microsoft. CalDAV and iCal events are as action0 last had them (their repeats are only worked out in the app). An account that needs reconnecting is named in the widget; the last data stays.
  - The one exception to not keeping mail on the device: what the widgets show (the newest 25 messages per account, plus the newest 25 unread ones while a widget shows only unread mail, without their text beyond its start; and the events' title, time and place) is kept encrypted with the vault's key, only while a widget exists, and deleted with the last widget or the account (the accounts' addresses and calendars' names stay, encrypted, so a new widget can fill itself).
  - Language and light/dark follow action0. Added from Android's widget list or Settings → App (Android 8+). Home screen only, not the lock screen.
