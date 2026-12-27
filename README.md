# action0 mail

A fast, keyboard-first mail client that runs entirely in the browser. It is a static web app with no backend: it signs in with OAuth in the browser and talks to the mail provider's REST API directly. It installs like an app from the browser (see [Installing the web app](#installing-the-web-app)), and the same app also comes as a desktop app for Linux, Windows and macOS (see [Desktop app](#desktop-app)).

<p>
  <a href="docs/screenshots/inbox-light.webp">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.webp" />
      <img src="docs/screenshots/inbox-light.webp" alt="All inboxes: the folders of two accounts, the message list and an open conversation" />
    </picture>
  </a>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/calendar-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/calendar-dark.webp" />
          <img src="docs/screenshots/calendar-light.webp" alt="A week in the calendar with events in the colours of their calendars" />
        </picture>
      </a>
      <br />
      <sub><b>Calendar:</b> the calendars of every account in one week</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/composer-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/composer-dark.webp" />
          <img src="docs/screenshots/composer-light.webp" alt="A new mail in the composer, docked at the bottom right over the open conversation" />
        </picture>
      </a>
      <br />
      <sub><b>Writing:</b> a small window beside your mail, saved as you type</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/contacts-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/contacts-dark.webp" />
          <img src="docs/screenshots/contacts-light.webp" alt="The contacts of two accounts in one list, and one contact's details" />
        </picture>
      </a>
      <br />
      <sub><b>Contacts:</b> the address books of every account in one list</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/palette-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/palette-dark.webp" />
          <img src="docs/screenshots/palette-light.webp" alt="The command palette listing folders and actions that match what was typed" />
        </picture>
      </a>
      <br />
      <sub><b>Command palette:</b> every folder and action from one field</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="33%" valign="top">
      <a href="docs/screenshots/phone-list-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-list-dark.webp" />
          <img src="docs/screenshots/phone-list-light.webp" alt="The message list on a phone" />
        </picture>
      </a>
      <br />
      <sub><b>On a phone:</b> all inboxes</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/phone-reader-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-reader-dark.webp" />
          <img src="docs/screenshots/phone-reader-light.webp" alt="A conversation on a phone" />
        </picture>
      </a>
      <br />
      <sub>a conversation</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/screenshots/phone-agenda-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-agenda-dark.webp" />
          <img src="docs/screenshots/phone-agenda-light.webp" alt="The agenda on a phone" />
        </picture>
      </a>
      <br />
      <sub>the agenda</sub>
    </td>
  </tr>
</table>

The pictures show the demo, which needs no account: see [Quick start](#quick-start).

**Status:** Gmail: reading, archive, read/unread, move, labels, stars, Trash and Spam, search, writing, attachments, live updates, unsubscribe and label management, settings and signatures, conversation view. Microsoft (Outlook.com, Microsoft 365 / Exchange Online): the same with folders, and categories as labels. Other mail servers (IMAP/SMTP: GMX, web.de, iCloud, Yahoo, Fastmail, your own server) in the desktop and Android apps. Calendar: Google and Microsoft calendars, CalDAV calendar servers (in the apps) and iCal subscriptions in one view, with answers to invitations, and creating and editing events. AI assistant: summaries, questions about mail and help writing, with your own Claude, OpenAI, Gemini, OpenRouter or local model, or your ChatGPT plan in the apps. Filters and automatic replies for Gmail, Microsoft and mail servers with Sieve. Contacts: Google Contacts, Outlook contacts and CardDAV address books (in the apps), viewed and edited in one place, with groups, vCard import and export, and finding duplicates.

- Three columns: accounts and folders, message list, message. On tablets the folders move into a drawer; on phones you see one pane at a time and the back button works.
- Several accounts side by side, Gmail, Microsoft and other mail servers mixed, in the order you like: drag an account in the folder list, press <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> on it, or use **Move up** / **Move down** in its menu (right-click, long press) or under **Accounts**. The order applies everywhere accounts are listed (calendar, contacts, From, settings, widgets) and is kept per browser or app.
- Other mail servers (IMAP/SMTP) in the desktop and Android apps: enter your address, and action0 finds the settings like Thunderbird does (you can change them), then connects with your password or app password. Folders, search, conversations, writing and sending, drafts, and new mail within seconds (IDLE) work as with Outlook accounts (see [Other mail servers](#other-mail-servers-imap)).
- Microsoft accounts work with folders: drag or move mail into a folder (it leaves the one it was in), create folders right from **Move to…**, and archive, delete and spam move mail into Archive, Deleted Items and Junk Email. Undo puts it back into the folder it came from. The star is Outlook's flag, and **Flagged** lists flagged mail of every folder. Outlook's categories work like labels: they're listed under **Categories** in their colours (a category lists its mail from every folder), <kbd>l</kbd> adds or removes them, dropping mail on one adds it, and the reader shows them as coloured chips. Categories can be created, recoloured and deleted (Outlook can't rename them).
- Outlook's Focused Inbox: a Microsoft account's Inbox shows **Focused** and **Other** tabs (<kbd>g</kbd> <kbd>i</kbd> / <kbd>g</kbd> <kbd>o</kbd>), as Outlook sorted the mail. **Move to Other** / **Move to Focused** (⋯, context menus, the selection bar, or drop mail on the other tab) moves mail and teaches Outlook; **Always move to Other** / **Focused** also sorts the sender's future mail and moves their mail already in the Inbox. Only Focused mail counts as new: notifications, unread counts and All inboxes leave Other out. It turns on by itself once Outlook puts mail into Other; Settings → Reading → Focused Inbox turns it off or on per account and lists the senders that are always sorted.
- New mail and changes made elsewhere (on your phone, in Gmail web) show up by themselves: every minute while the app is in front, every five minutes in the background, and right away when you come back to the tab. The tab title shows the unread count of all inboxes, and desktop notifications (if you turn them on) tell you about new Inbox mail while you're in another tab or app. Phones only allow notifications for installed apps, so they aren't offered there yet.
- Archive, mark as read/unread, star, move, label, trash and report spam, for one message or a whole selection. Changes show up instantly and can be undone (<kbd>z</kbd>).
- Permanent deletion ("Delete forever", "Empty Trash/Spam") inside Trash and Spam, always with a confirmation; with Outlook and mail servers, emptying Trash also deletes the folders in it, and the question says how many.
- Drag messages onto a label in the folder tree to move them there; hold <kbd>Ctrl</kbd> (or <kbd>Alt</kbd>/<kbd>Option</kbd> on a Mac) to only add the label. Hold the mouse over a collapsed folder for a second and it opens (after the drop only the folders above the target stay open), and near the top or bottom of a long folder list the list scrolls by itself. On touch screens, use **Move to…** and **Labels…** in the selection bar instead.
- Write, reply, reply all and forward in a composer docked at the bottom right (full screen on phones). Basic formatting, address suggestions from your Google contacts, drafts that save themselves, and 30 seconds to take a sent mail back. A mail that couldn't be sent stays on screen with the reason until you try again or open it.
- Send later: Send's ▾ menu (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd>, the clock on phones) offers tomorrow morning, tomorrow afternoon, Monday morning and so on, the time picked last, or **Pick date & time…**. Outlook work and school accounts hand the mail to Exchange, which sends it even with action0 closed. Gmail, Outlook.com and other mail servers can't schedule, so the mail waits in Drafts and action0 sends it: the web app while a tab is open, the desktop app also from the tray, the Android app from a background job. Mail more than 30 minutes late isn't sent unasked: a bar offers **Send now**. A **Scheduled** folder (per account, and under "All accounts") lists what's waiting, with Send now, Change time, Edit and Cancel send.
- Snooze: <kbd>h</kbd>, the Snooze button or the context menu puts mail away until later today, tomorrow morning, this weekend, next week, the time picked last or **Pick date & time…**. It waits in a **Snoozed** folder (per account, and under "All accounts", soonest first) and comes back to the top of the Inbox, unread and tagged "Back from snooze", with a notification. The return time is kept with the mail at Gmail, Outlook or your mail server, so any action0 brings it back: the web and desktop apps on time while running (the desktop app also from the tray), otherwise at the next start; the Android app also from its background check. **Unsnooze** and **Change time** work from the Snoozed folder.
- Templates (canned replies): saved texts inserted at the cursor from the composer's **Templates** button or <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> (search, Enter), with `{first name}` and `{name}` filled in from the first recipient, in the subject too (German `{Vorname}`, `{Name}`), and their subject filling an empty one. **Save as template…** in the picker keeps what you wrote; Settings → Writing → Templates adds, edits, orders and deletes them, for every account or one. Kept in this browser (in the apps, the app's own storage).
- Attachments: pictures open in a viewer (<kbd>←</kbd>/<kbd>→</kbd>, <kbd>Esc</kbd>), PDFs in the browser's PDF viewer, everything else downloads. HTML and other files that could run code are never opened inside the app. Attach files with the paperclip, by dragging them onto the composer (or anywhere, to start a new mail) or by pasting; pictures dropped or pasted into the text appear inline, and cells pasted from a spreadsheet stay a table. Up to 25 MB per mail.
- Search as you type, in the current folder or everywhere. Gmail's search operators work (`from:`, `has:attachment`, `before:2026/01/01`, …). The search is part of the URL, so Back and reloading keep it.
- Sort the list by date, newest or oldest first.
- Filter the folder tree by name, to find a label quickly.
- Manage labels: create one right from the Labels or Move to… picker (type a name that doesn't exist yet; "Work/2026" nests it under Work), or with **New label** below the folder tree. Rename, recolour, move, hide and delete labels from a label's context menu (see below). **Manage labels** lists all of them, hidden ones included. Changes can be undone (<kbd>z</kbd>); deleting asks first.
- Swipe messages on touch screens: to the left archives, to the right marks read or unread. Settings → General → **Swipe actions** chooses what each direction does (archive, delete, read/unread, star, snooze, move, nothing). Everything can be undone.
- Context menus: right-click (a long press on touch screens, <kbd>Shift</kbd>+<kbd>F10</kbd> or the Menu key on the keyboard) on a message in the list, a message in the reader, a folder or label, or a calendar event shows what can be done with it. Messages: open (in a new tab), reply, archive, read/unread, star, move, labels, delete, spam, mail from the sender, copy the sender's address; on a selected message it acts on the whole selection, on any other just on that one, and in a conversation on just that message. Folders and labels: open in a new tab, mark all as read (undoable), empty Trash/Spam, and rename, colour, move, hide or delete your own. Events: open, edit, delete, colour (or Outlook categories), show as busy or free, join the meeting, copy its link, and Accept / Maybe / Decline. Contacts: open, write mail, show mail, copy the address, edit, merge, export, delete (on a selection: for all of them). <kbd>Shift</kbd>+right-click keeps the browser's own menu.
- Show original (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>U</kbd>, or **Show original** in the ⋯ menu and in a message's context menu): a message's headers and source. A summary says who sent it, whether it passed the SPF, DKIM and DMARC checks of your provider's server, and how long it took on each server along the way; every header can be filtered, and big attachments are left out of the shown source to keep it quick. Download saves it as an `.eml` file, Copy puts the whole source on the clipboard.
- Print (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>P</kbd>, or **Print** in the ⋯ menu and in a message's context menu): a message, or in conversation view the whole conversation, in a clean layout (subject, each message's From, To, Cc and date, its text and its attachments' names), without the app around it. Remote images print only where they're shown on screen. **Save as PDF** is the print dialog's own option (browsers, Windows "Microsoft Print to PDF", the macOS PDF button, Linux "Print to File", Android "Save as PDF").
- Unsubscribe from newsletters with one button next to the sender. It uses the sender's one-click unsubscribe (RFC 8058) when there is one, otherwise sends the unsubscribe mail, otherwise opens the sender's unsubscribe page. It can't be undone, so it asks first.
- Keyboard shortcuts for everything (press <kbd>?</kbd> in the app).
- Command palette (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>, or the ⌘ button at the top of the left column): one field to go anywhere (every account's folders and labels, All inboxes and the other combined views, the calendar's views, address books and groups, Settings' sections), to do whatever applies right now (with its shortcut shown), and to search mail everywhere. Words match the start of words, without minding accents, in the app's language. An empty field shows what you chose last (remembered in this browser).
- Light and dark mode: the switch next to "action0" at the top left chooses System (follows your device, the default), Light or Dark. The choice is remembered in this browser. HTML mail keeps the sender's design (light) in dark mode; plain-text mail follows the theme.
- Conversation view (Settings → Reading, off by default): one row per conversation ("Anna, me 3"), and the reader shows the whole conversation, oldest first, with older read messages folded to one line. Your replies and drafts show in place. Archive, labels, delete and the other actions apply to the whole conversation (in Microsoft accounts: to its messages in the folder you're in, like Outlook, so your sent replies stay in Sent Items); <kbd>n</kbd>/<kbd>p</kbd> move between its messages, <kbd>Enter</kbd> opens or closes one, and <kbd>r</kbd>/<kbd>f</kbd> answer the one at the cursor.
- All inboxes (with two or more accounts; at the top of the folder list, or <kbd>g</kbd> <kbd>u</kbd>): every account's Inbox in one list, by date, and where the app starts. A coloured bar shows each message's account, and the reader names it. Archive, read/unread, star, delete and spam work on a selection from several accounts as one action (one <kbd>z</kbd> undoes it); moving and labels work within one account. Search covers every Inbox, or every whole account with "Everywhere". Replies go out from the message's account, and new mail from the account you last sent from.
- Combined Starred, Sent and Drafts next to All inboxes, under "All accounts" at the top of the folder list (it can be collapsed): every account's starred mail (Outlook's and IMAP's flags count), sent mail or drafts in one list, working like All inboxes. A combined draft opens in the composer from its own account. Inside a combined view <kbd>g</kbd> <kbd>i</kbd> / <kbd>s</kbd> / <kbd>d</kbd> stay combined.
- A calendar (the **Mail | Calendar** switch at the top left, or <kbd>g</kbd> <kbd>c</kbd>): the calendars of every Google and Microsoft account, of mail server accounts and other calendar servers (CalDAV, in the apps; see [Calendar servers](#calendar-servers-caldav)), and calendars added by their iCal address, in one week, month or agenda view (day and agenda on phones). Tick or untick each calendar; overlapping events sit side by side. Invitations get **Yes / Maybe / No**, in the event and right inside the invitation mail, which also says what else is planned at that time. Changing an answer can be undone (<kbd>z</kbd>).
- Creating and editing events: **New event** (or <kbd>c</kbd>), a click or a drag across empty time (a day in month view makes an all-day event) opens the editor: title, time, repeats (daily, weekdays, weekly, monthly, yearly; until a date), calendar, Google Meet or Teams video call, location, guests (with the same address suggestions as mail), description, colour, busy or free, and attachments. Drag events to move them, or their bottom edge to change their length; on touch screens a long press lifts an event first (let go without moving, and its menu opens). Repeating events ask whether a change is for this event, this and the following ones, or all. On Google calendars, changes to events with guests ask whether to tell them; Microsoft always tells them. Every change can be undone (<kbd>z</kbd>), except deleting a Microsoft meeting with guests (it asks first). Invitations from others and read-only calendars can't be changed.
- Colour, busy/free and attachments of events: a colour of its own (one of Google's eleven, also on calendar servers; on Outlook the account's categories) and whether your time shows as busy or free (Outlook also tentative, out of office and working elsewhere), in the editor or from the event's context menu, also for invitations: they're only your own there, so nobody is told. Free events look paler and don't count as a clash. Files are attached with **Attach files** or by dropping them while an event is being written, up to 25 MB per event (20 MB on Outlook.com, 2 MB on calendar servers), and open like a mail's attachments. Google keeps them in your Google Drive, where the guests can read them; action0 asks for Drive the first time and only ever sees files it put there itself. If Google can't share a file with a guest (no Google account), action0 names them. Files linked from OneDrive can be opened, not changed.
- English and German: the interface follows the browser's language, and Settings → General can choose English or Deutsch instead. Dates and numbers follow the browser's regional format (Austrian German writes "Jänner"); German replies quote with "Am 16.10.2026 um 20:59 schrieb …:".
- Settings (⚙ next to the theme switch): language, list density, where to go after archiving, what swiping a message does, when mail counts as read, remote images (ask, always, or remember trusted senders), spell checking, the undo-send time, desktop notifications, and your signatures.
- Spell checking while you write (mail, subject, signatures, event titles and descriptions), with your system's or browser's own checker: in the browser its languages (Chrome checks several at once), in the desktop app on Linux the dictionaries you tick in Settings → Writing (several at once), on macOS the language macOS detects, on Windows the display language, on Android the phone's spell checker (tap an underlined word for suggestions). Settings → Writing can turn it off.
- AI assistant (Settings → AI assistant, off until you set up a service): <kbd>b</kbd> summarizes the open mail or the whole conversation, <kbd>q</kbd> asks a question about it (follow-ups remember the earlier answers), **Reply with AI** writes a reply from a short instruction, and in the composer **✨** (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>J</kbd>) writes the mail, rewrites the selection or the whole draft (Shorter, More formal, Friendlier, Fix spelling & grammar, Translate), straight into the text and undoable as one step. You pick the service and model on the spot. Mail goes to the AI only when you press an AI button (see [AI assistant](#ai-assistant)).
- Several addresses: the composer's From field lists the addresses of every account (Gmail aliases, "send mail as", included), and replies go out from the address the mail was sent to. Choosing another account's address moves the draft there, files included. Each address has its own signature, edited in Settings and saved to Gmail; in a mail it shows exactly as recipients will see it, and × removes it.
- More From addresses for Microsoft and mail server (IMAP) accounts, which can't list their own: add them in **Settings → Writing → Addresses and signatures** (or **Add an address…** at the end of the From list), each with a name, an optional Reply to address and **Bcc to myself**. Replies to a `+tag` of your address (`me+shop@…`), or to any address at a domain you ticked as catch-all, go out from that address; the From field marks it "not set up" and offers **Add this address**. Kept in that browser or app.
- Filters (Settings → Filters): Gmail filters, Outlook rules and, in the apps, the Sieve filters of mail servers that offer them (ManageSieve, e.g. mailbox.org, Posteo, Dovecot servers; action0 finds the filter server, or you enter it). Conditions (from, to, subject, words, attachment, size) and actions in each provider's words (skip the Inbox, labels or categories, move to a folder, mark as read, star, forward, delete, never spam, stop); switch Outlook and Sieve rules on and off and change their order. **Filter mail like this** in a message's ⋯ and context menus starts a filter for its sender, and saving offers to apply it to the mail that's already there. Every change can be undone. Filters made elsewhere keep what action0 doesn't show; Sieve written by hand stays as it is.
- Contacts (the **Mail | Calendar | Contacts** switch at the top left, or <kbd>g</kbd> <kbd>p</kbd>): Google Contacts, Outlook contacts and, in the apps, the CardDAV address books of mail server accounts and calendar servers. **All contacts** (with two or more accounts) lists everyone by name with the account's colour; each account lists its address books (Outlook contact folders, CardDAV address books) and groups (Google labels, Outlook and vCard categories), and Google accounts their **Other contacts** (people Google saved because you wrote to them; **Add to contacts** keeps one). Search as you type, select several (<kbd>x</kbd>, <kbd>Shift</kbd>+click) to write to them, merge, export or delete them. A contact shows its picture, email addresses (**Write mail**, **Copy**), phone numbers (tap to call), postal addresses, birthday, websites and notes, with **Show mail** for the mail you exchanged. **New contact** (<kbd>c</kbd>) and **Edit** (<kbd>e</kbd>) open the editor: name, nickname, work, emails, phone numbers, addresses, birthday, websites, notes and groups (a new group is made right there), offering only what the account can store (Outlook keeps three email addresses, one website and birthdays with a year), and **Change photo** with a square crop (drag and zoom) and **Remove photo** (Outlook: photos can be changed on work accounts and never removed). Groups get a ⋯ menu (right-click, long press): rename, delete (the contacts stay), and a colour for Outlook categories (which Outlook can't rename); **New group** makes an empty one (not for vCard categories, which exist only on the cards that have them). Fields action0 doesn't show stay as they are. Every change can be undone (<kbd>z</kbd>); undoing a delete brings the contact back (on Google and Outlook as a new contact with the same details). Changing Google contacts asks Google once for permission to edit them.
- Contacts from mail: click a sender or recipient in the reader (or use a message's context menu) for **Write mail**, **Show mail**, **Copy address** and **Add to contacts** (the editor, filled in), or **Show contact** if they're one already.
- vCard files: **Import…** in an account's ⋯ menu, or drop `.vcf` files onto the contacts (vCard 2.1, 3.0 and 4.0, as exported by phones, Outlook, Apple and Google). A preview says how many there are, which address book they go into, how many are already there (same email or phone number: skip them, add what's new to them, or import them anyway) and what the address book can't store; one undo takes the whole import back. **Export as vCard** saves a contact, the selection or a whole account as one `.vcf` file (shared on Android).
- **Find duplicates** (an account's ⋯ menu) lists contacts that look like the same person (same email, phone number or full name, and which), each with what merging makes of them; **Merge** keeps every address and number once, joins notes and groups, keeps details action0 doesn't show, and deletes the copies. It says what an account has no room for before merging. Undoable, within one account.
- Automatic replies (out of office), in Settings → Filters: on or off, first and last day, subject, message, and who gets them (only your contacts; inside and outside the organisation for Microsoft 365). While they're on, a note above the message list says so, with **Turn off**.
- Safe HTML mail: sanitized, rendered in a sandboxed iframe without scripts, remote images blocked until you allow them.
- Two demo accounts with sample mail, calendars and contacts (one Gmail-like, one Outlook-like), so you can try the UI, All inboxes included, without signing in.

## Quick start

Requires Node.js 22.12 or newer (CI uses the version in `.nvmrc`).

```sh
npm install
npm run dev
```

Open <http://localhost:5173/?demo> to start with the demo accounts. To read your Gmail, set up an OAuth client first (next section); for Outlook.com or Microsoft 365, register the app in Microsoft Entra ([Setting up Microsoft sign-in](#setting-up-microsoft-sign-in)).

## Setting up Google sign-in

The app uses the Google Identity Services token model with the full-access scope `https://mail.google.com/`. Everything except permanent deletion would work with the narrower `gmail.modify`; "Delete forever" and "Empty Trash" need full access. For address suggestions and the contacts it also asks for read access to your contacts (`contacts.readonly`, `contacts.other.readonly`), and for editing your Gmail signatures in Settings it asks for `gmail.settings.basic`; both are optional. Changing contacts needs `contacts`, which is asked for only on the first change. You need your own OAuth client ID; it is not a secret and is embedded in the built app.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create a project (or pick an existing one).
2. Go to **APIs & Services → Library**, search for **Gmail API** and enable it. Do the same for the **People API** (address suggestions and the contacts) and the **Google Calendar API** (the calendar), and for the **Google Drive API** if you want to attach files to events (Google keeps an event's files in Drive).
3. Go to **Google Auth Platform** (formerly _OAuth consent screen_) and configure it:
   - **Branding:** an app name and your support email.
   - **Audience:** choose **Internal** if you only use accounts of your own Google Workspace organization. Otherwise choose **External**, keep the publishing status at **Testing**, and add every Gmail address you want to use under **Test users**.
   - **Data access:** add the scopes `https://mail.google.com/`, `https://www.googleapis.com/auth/contacts.readonly`, `https://www.googleapis.com/auth/contacts.other.readonly`, `https://www.googleapis.com/auth/contacts`, `https://www.googleapis.com/auth/gmail.settings.basic`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/drive.file` (only files action0 creates itself). If you set the app up earlier with fewer scopes, add the missing ones; each account then reconnects once (`contacts` and `drive.file` are the exceptions: they're asked for on the first change to a contact and the first file attached to an event, so nobody reconnects for them).
4. Go to **Clients → Create client**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins:** `http://localhost:5173` (used by both `npm run dev` and `npm run preview`). Add the URL of any deployment later.
   - **Authorized redirect URIs:** none needed.
5. Copy the client ID and give it to the app, either way works:
   - **In the app:** **Add account → Google** shows these steps (with the exact origin to copy) and a field for the client ID. It's saved as a setting in that browser. This also works on a deployed site, without a rebuild.
   - **In `.env.local`** in the project root; this takes precedence over the setting in the browser:

     ```sh
     cp .env.example .env.local
     # then edit .env.local:
     VITE_GOOGLE_CLIENT_ID=1234567890-abc123.apps.googleusercontent.com
     ```

6. **Add account → Google → Continue with Google**, choose your account and allow access.

Things to know:

- `https://mail.google.com/` is a _restricted_ scope. In **Testing** mode (or with an **Internal** app) that's fine for you and your test users; Google shows a "Google hasn't verified this app" warning that you can continue past. Publishing the app for everyone would require Google's verification and a security assessment.
- Google issues access tokens that last **one hour** and no refresh token to browser apps without a backend. The app refreshes the token on your next click or key press shortly before it expires (the Google popup opens and closes by itself while you're signed in to Google). If that's not possible, a bar offers a one-click **Reconnect**. On touch devices the popup would open as a new tab, so there the bar appears a few minutes before expiry instead.
- Live updates need a valid Google token too. If the tab sits unused for more than an hour, the token can't be renewed without a click, so updates and notifications pause; the tab title then says "Reconnect".
- By default a message counts as read once it has been on screen for 1.5 seconds, so skimming through the list with <kbd>j</kbd>/<kbd>k</kbd> doesn't mark everything read (Settings can change that).
- If you declined the settings permission, signatures can't be saved; Settings then offers **Allow editing**, which asks Google again.
- Calendar access is optional, too: accounts connected before the calendar existed (or that unticked it) show **Allow calendar** in the calendar's column, which asks Google once. Mail keeps working either way.
- Contacts are read with the contacts permission given when connecting; the first change (a new or edited contact, a delete, a merge, an import) asks Google once for permission to edit them. Declined, they stay read-only.

### Troubleshooting Google sign-in

Google shows these errors in its own window, so the app can't see them; the wizard lists them under _Did Google show an error?_.

| Google says                                                             | Fix                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Error 401: invalid_client**, _no registered origin_                   | The client has no **Authorized JavaScript origin** for the address you opened (or isn't of type _Web application_). Add exactly `http://localhost:5173`: `http`, no trailing slash, `localhost` rather than `127.0.0.1`. Redirect URIs stay empty. Changes take a few minutes. |
| **Error 400: origin_mismatch**                                          | Same cause: the address in the browser isn't one of the registered origins.                                                                                                                                                                                                    |
| **Access blocked: … has not completed the Google verification process** | Your address isn't a test user. Add it under **Audience → Test users**.                                                                                                                                                                                                        |
| A message about your **organization** or **administrator**              | Your Google Workspace admin blocks unverified apps. Only they can allow it.                                                                                                                                                                                                    |
| The popup doesn't open                                                  | The browser blocked it. Allow popups for the site and click again.                                                                                                                                                                                                             |
| Address suggestions only come from recent mail                          | The composer says why: either the **People API** isn't enabled in your Google Cloud project (enable it, wait a few minutes), or contacts access was declined in the Google window (sign out and add the account again to be asked once more).                                  |

## Setting up Microsoft sign-in

Microsoft accounts use [MSAL.js](https://github.com/AzureAD/microsoft-authentication-library-for-js) (authorization code flow with PKCE, in a popup) and Microsoft Graph. You need your own app registration in **Microsoft Entra**; its client ID isn't a secret. Registering needs an Entra directory: any Microsoft 365 work or school account, or a free Azure account. A personal Outlook.com account can _sign in_ to the app, but can't register one.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com/) → **App registrations** → **New registration**.
   - **Name:** e.g. action0.
   - **Supported account types:** **Accounts in any organizational directory and personal Microsoft accounts** (work, school and Outlook.com accounts).
   - **Redirect URI:** platform **Single-page application (SPA)**, `http://localhost:5173/redirect.html`. Add the same path on any deployment later (`https://…/redirect.html`).
2. Open **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions** and add `Mail.ReadWrite`, `Mail.Send`, `People.Read`, `Calendars.ReadWrite`, `Contacts.ReadWrite` (the contacts) and `MailboxSettings.ReadWrite` (for Outlook's categories; `User.Read` is already there). None of them needs an administrator's consent. No client secret, no certificate.
3. Copy the **Application (client) ID** from the app's **Overview** and give it to the app: in **Add account → Microsoft** (saved as a setting in that browser), or as `VITE_MICROSOFT_CLIENT_ID` in `.env.local` (takes precedence).
4. **Add account → Microsoft → Continue with Microsoft**, choose your account and allow access.

Things to know:

- Tokens stay in sessionStorage. MSAL renews them by itself for about 24 hours (and longer while the browser is signed in to Microsoft and allows the hidden renewal frame); after that, or in a new tab without a Microsoft session, the **Reconnect** bar asks for one click.
- Some organizations only allow apps an administrator approved. Microsoft then says _Need admin approval_, and the app explains that only your IT can allow it.
- Outlook's own signatures can't be read through Graph: set yours up once in **Settings → Writing**; it's saved in that browser. Graph can't list "send as" addresses either: add the ones you may use there too (aliases of your Outlook.com account, or addresses your administrator gave you "Send as" permission for). Outlook refuses others, and the app says so.
- **Delete forever** works like Outlook's <kbd>Shift</kbd>+<kbd>Delete</kbd>: Outlook can still bring messages back for a while under _Recover deleted items_. Deleting a folder moves it and its mail to Deleted Items, as Outlook does.
- Attachments: up to 25 MB per mail for work and school accounts, 20 MB for Outlook.com. Files over 3 MB go up in pieces through an upload session.
- Live updates follow every folder with Graph's change lists ("delta"); changes to mail older than 30 days that were made elsewhere show up when the folder is opened again, except read/unread state and moves, which always come through.
- Conversations are Outlook's own (what Outlook web groups together). Graph can't list conversations, so the app groups the folder's messages itself; a page of conversations takes a few more requests than a page of messages.
- Outlook's Focused/Other comes later.
- Calendar access has its own consent: accounts connected before the calendar show **Allow calendar** in the calendar's column (one popup); new accounts consent while connecting. Contacts work the same way: **Allow contacts** in the contacts' column.

## Calendars by address (iCal)

**Add calendar by address…** in the calendar's column subscribes to an `.ics` calendar (`https://` or `webcal://`). The web app reads it straight from the browser, which only works when the calendar's server allows that (it has to send `Access-Control-Allow-Origin`). Many don't, including Google's and Outlook's own "secret iCal addresses", iCloud, and Nextcloud by default; the dialog then says so instead of adding it. The [desktop app](#desktop-app) reads any of them. To change events, connect the calendar server instead ([Calendar servers](#calendar-servers-caldav)).

iCal addresses are often secret (whoever has one can read the calendar), so treat them like passwords: they're saved in this browser's settings (localStorage), shown with an **iCal** mark, and **Remove** forgets them. iCal calendars are read-only and refresh every 15 minutes.

### Troubleshooting Microsoft sign-in

| Microsoft says                                                                    | Fix                                                                                                                                            |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **AADSTS50011**: the redirect URI doesn't match                                   | Add exactly `http://localhost:5173/redirect.html` (or your deployment's) as a redirect URI of platform **Single-page application**, not _Web_. |
| **AADSTS700016**, _unauthorized_client_, or "not supported for personal accounts" | The client ID is wrong, or **Supported account types** under **Authentication** doesn't include the kind of account you used.                  |
| **Need admin approval** (AADSTS65001, 90094)                                      | Your organization only allows approved apps. An administrator has to grant consent for the app in Entra (**Enterprise applications**).         |
| The popup doesn't open                                                            | The browser blocked it. Allow popups for the site and click again.                                                                             |

## Other mail servers (IMAP)

In the desktop and Android apps, **Add account → Other mail server** connects any provider with IMAP and SMTP. Browsers can't open those connections, so the web app shows the card greyed out.

1. Enter your address and name. action0 looks up the server settings: at your provider, in Mozilla's provider database (which learns only the domain), or through your domain's mail servers. Gmail and Outlook/Microsoft 365 addresses are better added as their own account types, and the wizard says so.
2. Check the settings (open **Server settings** to change them) and enter your password. Most big providers want an **app password** for other mail apps: the wizard links to the page where you make one.
3. **Connect** tests IMAP and SMTP. A server whose certificate your system doesn't trust (typical for your own server) shows the certificate's fingerprint; trust it only if it's yours. It's trusted for this account only, and **Forget certificate** in the Accounts panel undoes it.

| Provider                   | What to do first                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| GMX, web.de                | Switch on "POP3/IMAP access" in the web mail's settings                                   |
| iCloud                     | Make an app-specific password at account.apple.com (two-factor authentication must be on) |
| Yahoo, AOL                 | Make an app password in the account's security settings (or see the sign-in below)        |
| Fastmail                   | Make an app password (Settings → Privacy & Security); IMAP needs a paid plan              |
| Gmail                      | Better as a Gmail account; over IMAP it needs an app password (2-Step Verification on)    |
| Outlook.com, Microsoft 365 | Add as a Microsoft account: Microsoft doesn't allow passwords over IMAP                   |
| Your own server            | Usually nothing; its certificate may need trusting once                                   |

The password stays in the app's encrypted vault (its key in the system's keychain). Mail isn't stored on your computer: lists and messages load from the server, as with the other accounts. Archive, Trash and Junk use the server's folders and create "Archive" (or Trash, Junk) if it has none; signatures and further From addresses are kept in the app. Contacts come from the account's CardDAV address books once its calendar server is set up ([Calendar servers](#calendar-servers-caldav)), and can be edited there. Filters and automatic replies work where the server offers Sieve filters to mail programs (ManageSieve, port 4190: Dovecot servers, mailbox.org, Posteo, …); GMX, web.de, iCloud, Yahoo and Fastmail don't, so their filters stay in their web mail. Whether the server accepts mail from another address is up to it: many only allow addresses of the same account.

**Yahoo/AOL sign-in instead of an app password.** Yahoo approves apps for mail access by hand (AOL needs its own approval). If you have such a registration, put its client ID (and secret, if Yahoo gave one) into `.env.local` as `VITE_YAHOO_CLIENT_ID` / `VITE_YAHOO_CLIENT_SECRET` (AOL: `VITE_AOL_CLIENT_ID` / `VITE_AOL_CLIENT_SECRET`), or enter it in the wizard; the redirect address to register is `http://127.0.0.1`. Then **Sign in with Yahoo** appears.

## Calendar servers (CalDAV)

In the desktop and Android apps, calendars on a CalDAV server show up next to the others and work like Google's: create, change and delete events (repeating ones too), reminders, colours, busy/free, files, guests, and **Yes / Maybe / No** to invitations, also right in invitation mails. The server's address books (CardDAV) show up in the contacts, where they can be edited, and give mail server accounts address suggestions: contacts first, then people from recent mail. The web app can't reach CalDAV servers (they don't allow browser apps), so there **Add calendar server…** is greyed out.

- **A mail server account's calendars:** when you add the account, action0 looks for its calendar server (the way Thunderbird and iPhones do), names it, and asks whether to show its calendars; only then does the mail password go there. Accounts added before get **Set up calendar** in the calendar's column (and **Set up calendar and contacts** in the contacts' column). The mail login is used unless you enter another one.
- **A calendar-only server** (Nextcloud, Radicale, Baïkal, a provider whose mail you don't use here): **Add calendar server…** in the calendar's column, with its address, user name and password.

If a server leads to one on another domain, action0 asks before signing in there. The connection is always encrypted, unless you type an address with `http://` yourself and confirm the warning (for a server in your own network).

The address books are found with the same login, also where a provider keeps contacts on another host (Fastmail, iCloud, GMX, web.de, Yahoo). In the contacts, a mail server account shows its own server's address books, and each calendar-only server its own; contacts can be created, changed and deleted there (read-only address books stay read-only), and a contact changed elsewhere meanwhile isn't overwritten: both changes are kept, and action0 asks when they're about the same detail. For suggestions, a mail server account uses its own server's contacts; accounts without any use those of your calendar-only servers (e.g. your Nextcloud). Contacts are kept in memory only.

| Provider        | Server address (if it isn't found)                                       | Login                                                      |
| --------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------- |
| iCloud          | `https://caldav.icloud.com`                                              | Apple ID with an app-specific password                     |
| Fastmail        | `https://caldav.fastmail.com/dav/`                                       | An app password with calendar access                       |
| mailbox.org     | `https://dav.mailbox.org`                                                | The mail login                                             |
| GMX, web.de     | `https://caldav.gmx.net`, `https://caldav.web.de`                        | The mail login                                             |
| Posteo          | `https://posteo.de:8443`                                                 | The mail login                                             |
| Nextcloud       | `https://<your cloud>/remote.php/dav`                                    | An app password (Settings → Security → Devices & sessions) |
| Your own server | Its address; a certificate your system doesn't trust can be trusted once | The server's login                                         |

Servers that send invitations and answers themselves (iCloud, Fastmail, Nextcloud, …) do so; for the others action0 sends them as calendar mails from your mail account and asks first, like Google calendars. Answering an invitation that isn't in your calendar yet adds it to the calendar you used last for new events. Logins are kept in the app's encrypted vault and are only ever sent to that server.

## Installing the web app

The web app installs like an app, with its own window and icon: in Chrome or Edge, **Install action0** in Settings → App (or the install icon in the address bar); on Android, the same or **Add to Home screen**; on iPhone and iPad, Safari's Share → **Add to Home Screen**; in Safari on the Mac, File → **Add to Dock**. Phones offer it once in a bar. Installed, it

- starts even without a network (its own files are kept; mail still loads from the provider, nothing of it is stored),
- shows the unread count on its icon,
- can notify you of new mail on phones (they only allow that for installed apps), while it's open or in the background,
- opens a new mail from email links on web pages, if you choose **Use action0 for email links** in Settings → App (Chrome, Edge, Firefox ask first),
- appears in Android's share sheet: sharing text, a link or files to action0 starts a new mail,
- offers new versions with a **Reload** bar.

The desktop and Android apps do all of this natively; installing the web app is for using it without them.

## Desktop app

The same app, as a desktop app built with [Tauri](https://tauri.app) (`src-tauri/`). It does everything the web app does, plus:

- Sign-in through your default browser, and it **stays signed in** across restarts (no hourly "Reconnect" for Google). Refresh tokens are kept only by the app's native side: encrypted in a file in the app's data folder, with the key in your system's keychain (Secret Service / KWallet / GNOME Keyring on Linux, Keychain on macOS, Credential Manager on Windows). The interface itself never sees them, only short-lived access tokens. Without a keychain, accounts stay signed in until you quit; if it's only locked, a bar offers to try again.
- Network requests go through the native side, so calendars by address (iCal) load from any server, not only those that allow browser apps.
- A **tray icon**: closing the window keeps action0 checking for mail in the tray (Settings → App can make closing quit instead). The tray menu has **Show action0**, **New mail** and **Quit**; <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Q</kbd> quits too. If a mail is still waiting to go out, quitting asks whether to send it now or keep it as a draft. The unread count shows on the dock/taskbar icon where the system supports it (macOS, Windows, KDE/Unity docks) and next to the tray icon. On GNOME, tray icons need the AppIndicator extension.
- **Default mail app**: `mailto:` links anywhere open a new mail in action0 (Settings → App → **Make action0 the default mail app**; on Windows and macOS you choose it in the system's settings). Links in mail open in your default browser; `mailto:` links in mail open a new mail.
- **Start with the system** (Settings → App, off by default): starts hidden in the tray.
- Attachments save through the system's Save dialog; PDFs open in your PDF viewer (from a folder that's emptied at every start).
- **Updates**: the app looks for a new version at start and once a day and asks before installing it (**Later** asks again the next day).
- **Spell checking** on Linux uses the hunspell dictionaries installed on the system (Debian/Ubuntu: `hunspell-de-de`, `hunspell-en-us`, …; Fedora and Arch: `hunspell-de`, `hunspell-en_us`, …; Gentoo: `app-dicts/myspell-de`, `app-dicts/myspell-en`, …); tick the languages in Settings → Writing. The AppImage may not find them outside Debian and Ubuntu (Settings then says the dictionaries couldn't be loaded); the .deb and .rpm use the system's.

### Running and building

| Command             | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `npm run app:dev`   | Runs the desktop app against the dev server (hot reload)                         |
| `npm run app:build` | Builds installers for this system into `src-tauri/target/release/bundle/`        |
| `npm run app:icon`  | Regenerates the app icons from `public/favicon.svg` (only when the icon changes) |

You need Rust (1.98 or newer) and, on Linux, WebKitGTK 4.1, librsvg and libayatana-appindicator (Debian/Ubuntu: `libwebkit2gtk-4.1-dev librsvg2-dev libayatana-appindicator3-dev libxdo-dev libssl-dev`, as in CI; Gentoo: `net-libs/webkit-gtk:4.1 dev-libs/libayatana-appindicator`). See Tauri's [prerequisites](https://v2.tauri.app/start/prerequisites/) for macOS and Windows.

On Linux, Docker can do without all of that: `npm run container:linux` builds the AppImage, `.deb` and `.rpm` into `out/linux/`, `npm run container:android` a test APK into `out/android/`, and `npm run container:check` runs everything CI checks ([Building in a container](docs/building-and-deploying.md#building-in-a-container)).

### Signing in from the desktop app

The desktop app needs its own OAuth registrations, because Google and Microsoft treat desktop apps differently from web apps. **Add account** shows these checklists too.

- **Google:** in the same Google Cloud project, under **Clients**, create a client of type **Desktop app** and copy its client ID **and client secret** (Google shows the secret only once; for desktop apps it isn't confidential). Paste both in the app, or put them into `.env.local` as `VITE_GOOGLE_DESKTOP_CLIENT_ID` and `VITE_GOOGLE_DESKTOP_CLIENT_SECRET`. While the Google app is in **Testing**, Google ends desktop sign-ins after 7 days: under **Audience**, choose **Publish app** to stay signed in (it stays unverified, which is fine for your own use).
- **Microsoft:** in the same app registration, under **Authentication** → **Add a platform** → **Mobile and desktop applications**, add the custom redirect URI `http://localhost/desktop` (the app listens on a random port; Entra ignores the port). The client ID is the same as for the web app.

### Releases

Pushing a version tag builds installers for Linux (AppImage, .deb, .rpm), Windows (installer) and macOS (universal .dmg) into a **draft** GitHub Release (`.github/workflows/release.yml`):

1. Set `"version"` in `package.json` (the app takes it from there) and in `src-tauri/Cargo.toml` (and refresh `src-tauri/Cargo.lock`, since CI builds with `--locked`), merge, then tag: `git tag v0.2.0 && git push origin v0.2.0`. The workflow first checks that the tag matches these versions and is on `main`, and runs everything CI checks; see [docs/releasing.md](docs/releasing.md) for the full checklist.
2. Check the draft release and publish it. Installed apps find the update through the release's `latest.json`.

Updates are signed. Create the key pair once with `npx tauri signer generate -w ~/.tauri/action0-updater.key`, put the public key into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, and add the private key (the file's content) and its password as the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep the private key safe: without it, installed apps can't be updated. Optionally, set the repository variables `VITE_MICROSOFT_CLIENT_ID` and `VITE_GOOGLE_DESKTOP_CLIENT_ID` (and the secret `VITE_GOOGLE_DESKTOP_CLIENT_SECRET`) to build your clients into the app. The installers aren't code-signed yet, so macOS Gatekeeper and Windows SmartScreen warn on first start.

## Android app

The same app for Android phones and tablets, from the same Tauri project (`src-tauri/gen/android`, plus action0's Kotlin side in `src-tauri/plugins/action0`). It does what the web app does in its phone layout, plus:

- **Stays signed in.** Google accounts sign in through **Google Play services**: Android renews access silently, and no Google refresh token is kept on the phone (phones without Play services can't add Google accounts). Microsoft accounts sign in in a browser tab, and their refresh token is kept like in the desktop app: encrypted in the app's data folder, with the key wrapped by the **Android Keystore**.
- **Notifications for new mail** while action0 isn't open (Settings → Notifications): Android checks about every 15 minutes, or less often to save battery. There's no server, so there's no push: new mail can take a while to show up.
- **Home screen widgets** (Android's list of widgets, or Settings → App): **Inbox** with your newest mail, of all inboxes or one account, all of it or only unread; and **Agenda** with the events of the next 30 days, in their colours. A tap opens the message or event in action0. They refresh while action0 is open, with the check above, and with their Refresh button; events from CalDAV servers and iCal addresses only while action0 is open. What they show is the only mail and calendar content kept on the phone: encrypted, and only while there's a widget.
- **Sharing**: "Share → action0" in other apps starts a new mail with the shared files, link or text; `mailto:` links open a new mail. Attachments have a **Share** button; PDFs open in your PDF app, and **Download** asks where to save.
- The Back button and gesture go back through the app like Back in the browser; the status and navigation bars follow the theme.
- **Updates**: the app says when a newer version is on the release page (Settings → App → **Check for updates**). Install it over the old one; accounts stay.

### Installing

Download `action0_<version>_android.apk` from the [latest release](https://github.com/LaughInJar/action0-mail-client/releases/latest) on your phone, open it, and allow installing from that app when Android asks. (From 2027, Google requires apps installed outside the Play Store to come from verified developers; Play Store distribution comes later.)

### Signing in from the Android app

The app needs its own registrations, because Google and Microsoft know Android apps by their package name (`app.action0.mail`) and the fingerprint of the key the APK is signed with. **Add account** shows both values, ready to copy.

- **Google:** in the same Google Cloud project, under **Clients**, create a client of type **Android** with the package name `app.action0.mail` and the **SHA-1** fingerprint of the signing key. There's nothing to paste into the app. The account has to be on the phone (Android settings → Passwords & accounts). Development builds are signed with your debug key: add a second Android client with its SHA-1 (`keytool -list -v -keystore ~/.android/debug.keystore -storepass android`).
- **Microsoft:** in the same app registration, under **Authentication** → **Add a platform** → **Android**, enter the package name `app.action0.mail` and the **signature hash** (the same fingerprint, as base64). Entra then shows the redirect URI `msauth://app.action0.mail/<hash>`. The client ID is the same as for the web app. Companies that only allow apps on managed devices (Intune, through Microsoft Authenticator or Company Portal) aren't supported yet.

### Building the Android app

`scripts/android-setup.sh --emulator` installs what's needed into your home folder only: rustup with the Android targets (your PATH isn't changed), JDK 21, and the Android SDK with NDK r29, the emulator and an image with Google Play. Then:

| Command                                          | What it does                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `npm run android:dev`                            | Runs the app on the emulator or a phone (USB debugging) with hot reload        |
| `npm run android:build -- --debug --apk`         | A debug APK in `src-tauri/gen/android/app/build/outputs/apk/`                  |
| `npm run android:build -- --apk --target x86_64` | A release APK for the emulator (signed if `keystore.properties` exists, below) |

Both scripts set up the environment with `scripts/android-env.sh`. Start the emulator with `emulator -avd action0` (after `. scripts/android-env.sh`).

Release builds are signed with your own key. Create it once (`keytool -genkeypair -keystore action0-release.jks -alias action0 -keyalg RSA -keysize 4096 -validity 10000`), keep it safe (Android only installs updates signed with the same key), and add it as the repository secrets `ANDROID_KEYSTORE_BASE64` (`base64 -w0 action0-release.jks`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. The release workflow then adds the signed APK (and an AAB for Google Play) to each release. To sign locally, write them into `src-tauri/gen/android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`; it's git-ignored).

## Testing on a phone

`npm run dev:lan` makes the dev server reachable on your local network. The demo works there right away (`http://<your-ip>:5173/?demo`).

Google and Microsoft sign-in do not: both only allow plain `http://` for `localhost`. To sign in from a phone, serve the app over HTTPS, for example through a tunnel, and add that HTTPS origin to the OAuth client's _Authorized JavaScript origins_ (Google) and `https://<tunnel>/redirect.html` as an SPA redirect URI (Microsoft). Vite only accepts known host names, so also add the tunnel host to `server.allowedHosts` in `vite.config.ts` while testing.

## Scripts

| Command           | What it does                                                    |
| ----------------- | --------------------------------------------------------------- |
| `npm run dev`     | Dev server on <http://localhost:5173>                           |
| `npm run dev:lan` | Same, reachable from other devices on the network               |
| `npm run build`   | Typecheck and production build into `dist/` (with a strict CSP) |
| `npm run preview` | Serve the production build on port 5173                         |
| `npm test`        | Run all tests once (`npm run test:watch` to keep watching)      |
| `npm run lint`    | ESLint (strict, type-aware, accessibility rules)                |
| `npm run format`  | Format everything with Prettier (`format:check` only checks)    |
| `npm run check`   | Everything CI runs: typecheck, lint, format check, tests, build |

The desktop app has its own scripts (`app:dev`, `app:build`); see [Desktop app](#desktop-app). So does the Android app (`android:dev`, `android:build`); see [Android app](#android-app). `container:check`, `container:linux` and `container:android` run the checks and builds in Docker ([Building in a container](docs/building-and-deploying.md#building-in-a-container)).

## AI assistant

The AI assistant works with an AI service you bring; action0 has no server in between, so your mail goes straight to the service you choose, and only when you press an AI button (the first time, a note says what it gets). Set services up in **Settings → AI assistant → Add AI service**; **Test and add** checks the key or address by loading the service's models. Several can be set up, and every AI panel and field has a picker for the service and model.

| Service                | What you need                                                                                                             | Notes                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Claude**             | An API key from [Anthropic's console](https://platform.claude.com/settings/keys) (paid per use)                           | Claude.ai subscriptions can't be used by other apps (Anthropic doesn't allow it).                                                                                                                                                                                                    |
| **OpenAI**             | An API key from [OpenAI's platform](https://platform.openai.com/api-keys)                                                 | Not your ChatGPT subscription; for that, see ChatGPT below.                                                                                                                                                                                                                          |
| **Gemini**             | An API key from [Google AI Studio](https://aistudio.google.com/apikey)                                                    | With a free key, Google may use what you send to improve its products, read by people. Prefer a paid key for mail.                                                                                                                                                                   |
| **OpenRouter**         | An [OpenRouter](https://openrouter.ai) account with credit: click **Sign in with OpenRouter** (or paste a key)            | One account for Claude, GPT, Gemini and many more.                                                                                                                                                                                                                                   |
| **ChatGPT**            | A ChatGPT Go, Plus or Pro plan: **Continue with ChatGPT**                                                                 | Desktop app only (OpenAI allows this sign-in in apps, not on websites). Uses your plan's limits; see and limit action0's use in ChatGPT's settings → Usage.                                                                                                                          |
| **Ollama / LM Studio** | The app running on your computer, with a model downloaded                                                                 | Nothing leaves your computer. A hosted copy of action0 (not `localhost`) needs the server to allow its address: `OLLAMA_ORIGINS=https://your.site ollama serve`, or **Enable CORS** in LM Studio's server settings. Chrome asks once whether the site may reach apps on your device. |
| **Other server**       | The address of an OpenAI-compatible API (e.g. Azure OpenAI's `https://<resource>.openai.azure.com/openai/v1`) and its key |                                                                                                                                                                                                                                                                                      |

**Keys.** In the web app a key is kept for the browser session (sessionStorage); tick **Remember in this browser** to keep it in localStorage instead, which means anyone using this browser profile could use it. The desktop and Android apps keep keys and the ChatGPT sign-in in their encrypted vault, never in the web view. **Copilot** has no interface other apps can use (GitHub Models was retired; Microsoft 365 Copilot's API needs a Copilot license and can't write text), so it isn't offered. The demo (`/?demo`) comes with a demo AI that answers with sample text.

## Keyboard shortcuts

| Keys                                                                                                            | Action                                                               |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| <kbd>j</kbd> / <kbd>k</kbd>, <kbd>↓</kbd> / <kbd>↑</kbd>                                                        | Next / previous message                                              |
| <kbd>Shift</kbd> + <kbd>j</kbd> / <kbd>k</kbd>                                                                  | Extend the selection                                                 |
| <kbd>x</kbd>                                                                                                    | Select or unselect the current message                               |
| <kbd>Esc</kbd>                                                                                                  | Clear the selection (phones: back)                                   |
| <kbd>Home</kbd> / <kbd>End</kbd>                                                                                | First / last loaded message                                          |
| <kbd>Space</kbd> / <kbd>Shift</kbd> + <kbd>Space</kbd>                                                          | Scroll the message                                                   |
| <kbd>g</kbd> then <kbd>i</kbd> / <kbd>s</kbd> / <kbd>d</kbd> / <kbd>a</kbd>                                     | Go to Inbox / Sent / Drafts / All Mail (combined in a combined view) |
| <kbd>g</kbd> then <kbd>u</kbd>                                                                                  | Go to All inboxes (with two or more accounts)                        |
| <kbd>g</kbd> then <kbd>o</kbd>                                                                                  | Go to Other (a Microsoft account's split Inbox; `g i` is Focused)    |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> (Mac: <kbd>⌘</kbd> + <kbd>K</kbd>)                                               | Command palette: go to, do or search                                 |
| <kbd>/</kbd>                                                                                                    | Search mail (Enter or ↓: to the results, Esc: end search)            |
| <kbd>g</kbd> then <kbd>f</kbd>                                                                                  | Filter folders (Enter opens the first match)                         |
| <kbd>c</kbd>                                                                                                    | Write a new mail                                                     |
| <kbd>r</kbd> / <kbd>Shift</kbd> + <kbd>r</kbd> / <kbd>f</kbd>                                                   | Reply / reply all / forward                                          |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> (Mac: <kbd>⌘</kbd> + <kbd>Enter</kbd>)                                       | Send (in the composer; <kbd>z</kbd> takes it back)                   |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Enter</kbd> (Mac: <kbd>⌘</kbd> + <kbd>Shift</kbd> + <kbd>Enter</kbd>) | Send later (in the composer)                                         |
| <kbd>Ctrl</kbd> + <kbd>U</kbd> (Mac: <kbd>⌘</kbd> + <kbd>U</kbd>)                                               | Show the original (headers and source)                               |
| <kbd>Ctrl</kbd> + <kbd>P</kbd> (Mac: <kbd>⌘</kbd> + <kbd>P</kbd>)                                               | Print the message or conversation                                    |
| <kbd>b</kbd> / <kbd>q</kbd>                                                                                     | AI: summarize / ask about the mail (once set up)                     |
| <kbd>Ctrl</kbd> + <kbd>J</kbd> (Mac: <kbd>⌘</kbd> + <kbd>J</kbd>)                                               | AI: write or rewrite (in the composer)                               |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>E</kbd> (Mac: <kbd>⌘</kbd> + <kbd>Shift</kbd> + <kbd>E</kbd>)         | Insert a template (in the composer)                                  |
| <kbd>Esc</kbd> in the composer                                                                                  | Close it; the draft is kept                                          |
| <kbd>a</kbd>                                                                                                    | Archive the message or selection                                     |
| <kbd>h</kbd>                                                                                                    | Snooze the message or selection until a time                         |
| <kbd>Shift</kbd> + <kbd>i</kbd> / <kbd>u</kbd>                                                                  | Mark as read / unread                                                |
| <kbd>z</kbd>                                                                                                    | Undo the last action                                                 |
| <kbd>v</kbd>                                                                                                    | Move to… (pick a mailbox, Enter moves)                               |
| <kbd>l</kbd>                                                                                                    | Labels… (toggle labels, Enter applies, Esc cancels)                  |
| <kbd>s</kbd>                                                                                                    | Star / unstar                                                        |
| <kbd>Delete</kbd> (Mac: <kbd>⌫</kbd>)                                                                           | Move to Trash; inside Trash: restore                                 |
| <kbd>Shift</kbd> + <kbd>s</kbd>                                                                                 | Report spam; inside Spam: not spam                                   |
| <kbd>Shift</kbd> + <kbd>Delete</kbd>                                                                            | Delete forever (inside Trash and Spam, with confirmation)            |
| <kbd>Enter</kbd> or <kbd>o</kbd>                                                                                | Open the message (phones)                                            |
| <kbd>n</kbd> / <kbd>p</kbd>                                                                                     | Next / previous message in a conversation                            |
| <kbd>Enter</kbd> or <kbd>o</kbd> in a conversation                                                              | Open or close the message at the cursor                              |
| <kbd>g</kbd> then <kbd>c</kbd>                                                                                  | Go to the calendar                                                   |
| <kbd>g</kbd> then <kbd>p</kbd>                                                                                  | Go to the contacts                                                   |
| In the calendar: <kbd>t</kbd>                                                                                   | Today                                                                |
| In the calendar: <kbd>←</kbd> / <kbd>→</kbd>, <kbd>k</kbd> / <kbd>j</kbd>                                       | Previous / next day, week or month                                   |
| In the calendar: <kbd>d</kbd> / <kbd>w</kbd> / <kbd>m</kbd> / <kbd>a</kbd>                                      | Day / week / month / agenda                                          |
| In the calendar: <kbd>c</kbd>                                                                                   | New event                                                            |
| In the calendar: <kbd>e</kbd> / <kbd>Delete</kbd>                                                               | Edit / delete the open event                                         |
| In the event editor: <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>                                            | Save                                                                 |
| In the contacts: <kbd>j</kbd> / <kbd>k</kbd>, <kbd>x</kbd>, <kbd>/</kbd>                                        | Next / previous contact, select, search                              |
| In the contacts: <kbd>c</kbd>                                                                                   | New contact                                                          |
| In the contacts: <kbd>e</kbd> / <kbd>Delete</kbd>                                                               | Edit / delete the contact (or the selection)                         |
| In the contact editor: <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>                                          | Save                                                                 |
| <kbd>?</kbd>                                                                                                    | Show all shortcuts                                                   |

With the mouse: click shows a message, <kbd>Ctrl</kbd>/<kbd>⌘</kbd>-click toggles, <kbd>Shift</kbd>-click selects a range. On touch screens, a long press opens the message's menu, and **Select** there starts selecting (then taps toggle); swiping sideways archives the message or marks it read or unread.

<kbd>Shift</kbd>+<kbd>F10</kbd> (or the Menu key), a right-click or a long press opens the context menu of a message, a folder or label, an event or a contact. In the menu, <kbd>↑</kbd>/<kbd>↓</kbd>, <kbd>Home</kbd>/<kbd>End</kbd> and <kbd>Enter</kbd> work, <kbd>Esc</kbd> closes it.

## Architecture

action0 is a React app with no server of its own: it signs in with OAuth and calls the providers' APIs straight from the browser (or, in the desktop app, through its native side). The interface depends only on provider-agnostic contracts in `src/core` (a JMAP-style mailbox model where a message has a set of mailboxes of kind label, folder or view, and writes are _intents_ that each provider translates). TanStack Query caches server state, Zustand holds UI state, and every change is applied optimistically with undo.

The full picture, with the module map, the import rules, and how a click travels to the provider and back, is in [docs/architecture.md](docs/architecture.md); the domain model is in [docs/domain-model.md](docs/domain-model.md).

### What is stored where

| Where          | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | How long                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Memory         | Message bodies, inline images, which messages may load remote images; what you're writing and its files (they save to the account's Drafts, never to browser storage); opened attachments (a few minutes); contacts, their pictures and contact suggestions; a vCard file being imported; the AI assistant's answers                                                                                                                                                                                                                    | Until reload                        |
| sessionStorage | OAuth access tokens (Google's, and MSAL's token cache); AI service keys (web app, unless remembered); mailbox lists, message list pages, calendar lists and events (cache; search results stay in memory)                                                                                                                                                                                                                                                                                                                               | Tab session, ≤ 10 min for the cache |
| localStorage   | Account list (provider + email address), column widths, tree expansion, sort order, theme, settings (including the language, the addresses of senders you trust with remote images, the From addresses, catch-all domains and signatures of Microsoft and mail server accounts, iCal addresses, which calendars are ticked, the address book new contacts go into), dismissed and snoozed event reminders (ids and times, until the event ends), each account's colour, the AI services set up (no keys), AI keys you chose to remember | Until sign-out                      |

Tokens never go to localStorage (an AI service's key only if you tick **Remember in this browser**), and mail content is never stored long-term. In the desktop app, refresh tokens, IMAP and calendar server passwords and AI keys are kept by its native side only (encrypted, with the key in the system's keychain), and PDFs opened with another app are written to a folder that's emptied at every start. The Android app keeps Microsoft refresh tokens the same way (the key wrapped by the Android Keystore) and no Google refresh tokens at all; its background check keeps only when it last checked and which message ids it notified. While there's a home screen widget, what it shows is kept too, encrypted.

### Security model for HTML mail

1. **DOMPurify** removes scripts, event handlers, `javascript:` URLs, forms, frames and `<meta>`/`<base>` tags.
2. The mail is shown in an **iframe sandbox without `allow-scripts`** (`allow-same-origin` is only there so the app can measure the content's height, which is safe without scripts).
3. A **Content Security Policy inside the iframe** (`default-src 'none'`) blocks every remote request — images, CSS backgrounds and imports, fonts — until you click _Load images_, which allows remote images for that message only. Inline (`cid:`) images are embedded as `data:` URLs.

The production build also sets a strict CSP for the app itself. It lets the app connect to any https address (`connect-src https:`) for one reason: one-click unsubscribe sends a POST to the sender's server (the AI services are https too). That request carries no cookies and no referrer, and the app never reads the answer. `http://localhost` and `127.0.0.1` are allowed for local AI servers. Frames are limited to Google's sign-in, Microsoft's sign-in (MSAL renews tokens in a hidden frame) and the app's own `redirect.html`, where Microsoft's sign-in returns.

## Documentation

The developer documentation is in [`docs/`](docs/README.md):

- [Architecture](docs/architecture.md), [domain model](docs/domain-model.md) and [providers](docs/providers.md)
- [Design decisions](docs/decisions.md): why it's built this way
- [Development](docs/development.md) and [testing](docs/testing.md)
- [Building and deploying](docs/building-and-deploying.md) and [releasing](docs/releasing.md)
- [The desktop app](docs/desktop-app.md), [IMAP and SMTP accounts](docs/imap.md), [the AI assistant](docs/ai.md) and [security](docs/security.md)

## Tests and CI

Tests use Vitest and React Testing Library and live next to the code (`*.test.ts(x)`). Provider APIs are always mocked: the Gmail and Microsoft Graph adapters are tested against [MSW](https://mswjs.io/) HTTP mocks (unhandled requests fail the test), the UI against the in-memory provider.

GitHub Actions runs typecheck, lint, format check, tests and build on every pull request and push to `main`, and checks the desktop app's Rust code (`cargo fmt`, `clippy`, `cargo test`) (`.github/workflows/ci.yml`). The desktop app's native side (sign-in, vault, network requests) has Rust unit tests in `src-tauri/src`; the interface's desktop behaviour is tested with a fake `Platform`. To make these checks mandatory for merging, add the **check** job as a required status check in the repository's branch protection rules.
