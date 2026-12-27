# The Android app

The Android app is the desktop app's Tauri project with an Android target: the same React UI (in its phone layout) and the same Rust side, plus a small Kotlin plugin for what only Android can do. This document describes what differs from the desktop app; the shared parts (networking, the vault, the sign-in bridge, IPC conventions) are in [desktop-app.md](desktop-app.md). User-facing features and the OAuth registrations are in the [README](../README.md#android-app); the reasons in [decisions.md](decisions.md) and the decisions log.

- [Overview](#overview)
- [Rust: what's shared, what's Android's](#rust-whats-shared-whats-androids)
- [The Kotlin plugin](#the-kotlin-plugin)
- [Sign-in](#sign-in)
- [The vault's key](#the-vaults-key)
- [The background check](#the-background-check)
- [Home screen widgets](#home-screen-widgets)
- [Phone integration](#phone-integration)
- [The Platform](#the-platform)
- [Building, running and debugging](#building-running-and-debugging)
- [Limits](#limits)

## Overview

```
┌──────────── web view (dist/) ────────────┐      ┌──── Rust (libaction0_lib.so) ────┐      ┌──── Kotlin (plugins/action0) ────┐
│ React UI ── Platform (native/android.ts) ┼─IPC─▶│ mobile.rs  files, notices, theme ┼─────▶│ Action0Plugin: Play services,     │
│          ── NativeAuthSession ───────────┼─IPC─▶│ oauth/     sign-in, tokens       ┼─────▶│ Custom Tabs, Keystore, intents,   │
│ providers ── nativeFetch ────────────────┼─IPC─▶│ net.rs     HTTP (reqwest)        │      │ files, notifications, WorkManager │
│          ◀── events: incoming, insets ───┼──────┼──────────────────────────────────┼──────┤                                   │
└──────────────────────────────────────────┘      │ background.rs ◀──── JNI ─────────┼──────┤ MailCheckWorker (no web view)     │
                                                  └──────────────────────────────────┘      └───────────────────────────────────┘
```

- The generated Android project lives in `src-tauri/gen/android/` and is committed with our edits: `MainActivity.kt` (edge to edge; which link opened the app), the intent filters in `AndroidManifest.xml` (`msauth://`, `mailto:`, Share), `res/xml/file_paths.xml` (only the cache is shared with other apps), SDK levels 36 and the release signing from `keystore.properties` in `app/build.gradle.kts`. Tauri regenerates `tauri.build.gradle.kts`, `tauri.settings.gradle` and `app/src/main/java/…/generated/` on every build (git-ignored).
- The app's package is the Tauri identifier, `app.action0.mail`.
- `src/main.tsx` detects the app (`"__TAURI_INTERNALS__" in window`) and calls `startNative()` (`src/platform/native/index.ts`), which loads `android.ts` when the user agent says Android, else `desktop.ts`.

## Rust: what's shared, what's Android's

`src-tauri/src/lib.rs` has one `run()` for both: `#[cfg_attr(mobile, tauri::mobile_entry_point)]` makes it the Android entry point. Desktop-only plugins (single instance, deep link, dialog, fs, notification, autostart, updater, process, window state) and `shell.rs` (tray, window, `mailto:` arguments) are behind `#[cfg(desktop)]`; their crates are desktop-only dependencies in `Cargo.toml`. Android gets `tauri-plugin-action0` (the Kotlin side), `jni` and `webpki-roots`.

| File                  | On Android                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `net.rs`              | The same `net_fetch`. TLS uses Mozilla's root certificates compiled in (`android_tls()`), because rustls' platform verifier would need its own Java side wired up. User-installed CAs aren't trusted.                                                                                                                                                                                          |
| `vault.rs`            | The same encrypted file. Opened lazily (`LazyVault`) on the first auth command, because its key comes from the Kotlin side, which can only be asked once the app runs.                                                                                                                                                                                                                         |
| `oauth/`              | Microsoft: the browser round trip with an `msauth://` redirect instead of the loopback (`round_trip`). Google: Play services instead of the browser (`play_sign_in`, `play_token`). See [Sign-in](#sign-in).                                                                                                                                                                                   |
| `ai/`                 | The same AI commands and `ai.vault`. OpenRouter and ChatGPT sign-ins run the loopback listener inside the app (see [Sign-in](#sign-in)).                                                                                                                                                                                                                                                       |
| `imap/`               | The same IMAP/SMTP commands and `imap.vault` ([desktop-app.md](desktop-app.md#imap-and-smtp)). Certificates are checked against Mozilla's roots, as in `net.rs`; discovery skips the MX step (apps can't read Android's DNS settings); the Yahoo/AOL sign-in runs the loopback listener inside the app like the AI sign-ins, and the tab comes back through `msauth://<package>/action0-imap`. |
| `files.rs`            | Shared: writes a file the UI sends (raw body, name and type in headers) into the cache's `open/` folder, emptied at every start.                                                                                                                                                                                                                                                               |
| `mobile.rs` (Android) | The `mobile_*` commands, `KeystoreKey` (the vault's key store), and `kotlin()`, which calls the Kotlin side on a blocking thread.                                                                                                                                                                                                                                                              |
| `widgets.rs`          | What the home screen widgets show: the encrypted file, and loading it while the app isn't open (compiled everywhere, tested on desktop), with its JNI entry points. See [Home screen widgets](#home-screen-widgets).                                                                                                                                                                           |
| `background.rs`       | The background check's logic (compiled everywhere, so it's tested on desktop) and its JNI entry points (Android only).                                                                                                                                                                                                                                                                         |

**Threads.** The Kotlin side answers on the main thread, and synchronous Tauri commands run on it too. So every call into Kotlin goes through `mobile::kotlin()` (`spawn_blocking`) from an async command, and `auth_accounts` became async (it opens the vault).

Commands only the Android app registers:

| Command                          | What it does                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `mobile_info`                    | Version, OS, package, signing certificate's base64 SHA-1 and Microsoft's redirect for it            |
| `mobile_open_file`               | Writes the file to the cache and opens it with another app (`openFile`)                             |
| `mobile_share_file`              | The same, offered to other apps (`shareFile`, the share sheet)                                      |
| `mobile_save_file`               | The same, saved where the user picks (`saveFile`, "Save to…"); false if cancelled                   |
| `mobile_read_shared`             | Hands over a file another app shared (copied into `cache/shared/` by Kotlin) once, then deletes it  |
| `mobile_notify`                  | Shows a notification whose tap opens an `action0://open` link                                       |
| `mobile_notification_permission` | `granted`, `denied` or `prompt`; with `ask`, asks first (Android 13+)                               |
| `mobile_configure_background`    | Saves the background check's on/off and texts, and schedules or cancels it                          |
| `mobile_synced`                  | Notes the unread Inbox messages an account shows in the app, so the check doesn't notify about them |
| `mobile_widgets`                 | Which home screen widgets there are, and whether the launcher lets the app offer one                |
| `mobile_feed_widgets`            | Takes what the app shows for the widgets, and draws them if it changed                              |
| `mobile_pin_widget`              | Android asks whether to put a widget (`mail` or `agenda`) on the home screen                        |
| `mobile_set_theme`               | Status and navigation bar icons, and the window background below the page, follow the theme         |
| `mobile_print`                   | Prints the page through Android's print service (`print`; its dialog also saves a PDF)              |

### Bytes from the UI

Android's web view can't read a request's body, so Tauri's payloads are always JSON there: bytes passed to `invoke` would arrive as an array of numbers, slowly (25 MB took 8 seconds). `android.ts` therefore wraps `invoke` in `withBase64Bodies()` (`common.ts`): bytes go as `{ base64 }`, everything else as it is. `body::bytes()` (`body.rs`) reads them for `net_fetch`, `caldav_request`, `imap_send`, `imap_append` and the file commands. Use that wrapped `invoke` and `body::bytes()` for every new command that takes bytes. Answers aren't affected: they arrive as raw bytes.

## The Kotlin plugin

`src-tauri/plugins/action0/` is a Tauri plugin crate whose `android/` folder is a Gradle library (namespace `app.action0.plugin`, Play services auth, `androidx.browser`, WorkManager). `src/lib.rs` is the Rust API the app calls it through (`Action0Ext::action0()`, then `google_authorize`, `auth_tab`, `vault_key`, …, each a `run_mobile_plugin` call); on other platforms the plugin does nothing.

| Kotlin                                                                                                         | What it does                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `Action0Plugin.kt`                                                                                             | The commands (below), incoming intents, the insets and the sign-in tab's lifecycle                                                          |
| `VaultKey.kt`                                                                                                  | The vault's key, encrypted with an AES-256-GCM key that lives in the Android Keystore, stored in the app's preferences                      |
| `Notifications.kt`                                                                                             | The "New mail" channel and notifications; a tap starts the app's own launch activity with the `action0://` link (no other app can catch it) |
| `Background.kt`                                                                                                | `Background.schedule()` (WorkManager, every 15 minutes with a network) with `MailCheckWorker`, and `refreshWidgets()` with `WidgetWorker`   |
| `Widgets.kt`, `ActionWidget.kt`, `WidgetModel.kt`, `WidgetViews.kt`, `WidgetRows.kt`, `InboxWidgetSettings.kt` | The [home screen widgets](#home-screen-widgets)                                                                                             |
| `Native.kt`                                                                                                    | The JNI functions of `background.rs` and `widgets.rs`, and loading `libaction0_lib.so`                                                      |
| `AppState.kt`                                                                                                  | Whether the app is in front (the worker leaves it to the app then)                                                                          |

Commands Rust calls: `googleAuthorize`, `googleClear`, `authTab`, `signatureHash`, `vaultKey`, `saveVaultKey`, `openFile`, `shareFile`, `saveFile`, `notify`, `notificationPermission`, `setTheme`, `scheduleChecks`, `widgets`, `drawWidgets`, `pinWidget`, `print` (`PrintManager` with the web view's `createPrintDocumentAdapter`; the plugin keeps the web view from `load`). Commands the UI calls directly (they're the only ones in the plugin's `permissions/default.toml` and in `capabilities/android.json`): `pending` (links and shares that arrived before the UI listened) and `insets`, plus listening for the `incoming` and `insets` events. Rejections carry a code (`cancelled`, `interaction`, `noPlayServices`, `denied`, `network`, `noApp`) that Rust maps to the UI's error kinds.

## Sign-in

**Google: Play services.** `googleAuthorize` uses `Identity.getAuthorizationClient(…).authorize()` with the scopes and either the account or, for a new one, the prompt `SELECT_ACCOUNT` (without it, Play services quietly takes the account that granted access before, and a second one could never be added; the prompt overrides the account, so only one of them is set). If Google needs the user (account choice, consent), it returns a pending intent: shown when `interactive`, otherwise rejected as `interaction`, which Rust turns into "sign in again". The result is an access token and the granted scopes, no refresh token: `play_token()` asks again silently when the token (taken to last 50 minutes) runs low. The address comes from Gmail's `users/me/profile`. The vault keeps the account with the client id `play-services` and no refresh token; signing out clears the token in Play services and revokes the grant with the access token. Google identifies the app by package and signing certificate (an Android OAuth client in Google Cloud), so the app has no client ID; `createGoogleAndroidSetup()` makes the wizard skip that step. Error 10 (`DEVELOPER_ERROR`) means that client is missing.

**Microsoft: a Custom Tab.** `round_trip()` builds the redirect `msauth://app.action0.mail/<URL-encoded signature hash>` (`providers::msauth_redirect`), the authorize URL with PKCE and state as on the desktop, and calls `authTab`. The Kotlin side opens a Custom Tab and keeps the invoke pending; the `msauth://` intent filter brings the answer back to `MainActivity`, `onNewIntent` matches it against the redirect and resolves. If the app comes back to the front without it, the tab was closed: rejected as `cancelled` after a short delay. The code is redeemed in Rust and the refresh token kept in the vault, exactly like on the desktop. Custom schemes can be claimed by other apps; PKCE and the state check keep a caught code useless.

**AI sign-ins (OpenRouter, ChatGPT): a trial.** Both only come back to a loopback address (ChatGPT's documented flow allows nothing else), so `ai::round_trip()` runs the desktop's loopback listener inside the app and opens the sign-in page with `authTab`, waiting for `msauth://app.action0.mail/action0-ai` (the existing intent filter matches any path). When the browser reaches the loopback address, the listener takes the code and answers with a `302` to that link, so the tab closes and the app comes back; the rest is the desktop flow ([desktop-app.md](desktop-app.md#ai-assistant)). Whether OpenAI and OpenRouter accept this from a phone, and whether the Custom Tab follows the redirect without asking, is still to be confirmed on a device; if not, Android leaves ChatGPT to the desktop app and OpenRouter takes a pasted key.

## The vault's key

`KeystoreKey` (in `mobile.rs`) implements the vault's `KeyStore` with `vaultKey`/`saveVaultKey`. The accounts' vault, the IMAP accounts' (`imap.vault`) and the AI assistant's (`ai.vault`) share this one key (`SharedKey`), so the Kotlin side is asked once. `VaultKey.kt` keeps the 32-byte key encrypted (AES-GCM, IV first) in the app's preferences, with a key that's generated in and never leaves the Android Keystore (`action0-vault`). Rust's `keyring` crate has no Android store in its simple mode, and doing it in Kotlin lets the background worker pass the key to Rust without a second route.

If the kept key can't be opened (the app's data came back without the Keystore's key), `load()` answers "none yet": a new key and an empty vault take its place, and the accounts have to be connected again. A Keystore that only fails for the moment is an error instead, so nothing is given up for it (the accounts then last until the app quits). action0 keeps out of Android's backups and the transfer to a new phone altogether (`allowBackup="false"`, `res/xml/data_extraction_rules.xml`; [security.md](security.md#android-specifics)).

## The background check

`mobile_configure_background` writes `background.json` (in the app's data folder): on/off and the notification texts in the UI's language. `AndroidIntegration` calls it whenever the notifications setting or the language changes. `Background.schedule()` keeps a unique periodic WorkManager job (`action0-mail-check`, 15 minutes, needs a network; Android decides when it really runs) while notifications are on or a [widget](#home-screen-widgets) exists.

`MailCheckWorker.doWork()`:

1. Does nothing while the app is in front (`AppState.foreground`): the UI's own sync covers it.
2. Reads the vault's key (`VaultKey`), loads the Rust library and asks `Native.accounts()` for the accounts (keys, providers, addresses, scopes; no tokens).
3. Gets each Google account's token from Play services, silently; an account that needs the user is skipped until the app is opened.
4. Calls `Native.check()`, which runs `background::check()` on a one-off Tokio runtime: per account, unread Inbox mail received since its last check (minus 5 minutes for clock differences), at most 10, not notified before. Gmail: `messages.list` with `in:inbox is:unread after:` and a metadata fetch per message; Graph: `mailFolders/inbox/messages` filtered on `receivedDateTime gt … and isRead eq false` (plus `inferenceClassification eq 'focused'` for accounts whose Inbox is split, which `mobile_configure_background` passes along as `focused`), with an access token from the vault's refresh token (the rotated refresh token isn't kept: the app keeps its own, and earlier ones stay valid). IMAP accounts (from `imap.vault`, opened with the same key): log in (a Yahoo/AOL access token first, keeping a refresh token that rotated), `EXAMINE INBOX`, `UID SEARCH UNSEEN UID <last UID + 1>:*`, and the sender and subject of the newest 10 (`imap::new_unread()`); their ids are the ones the app uses (`e:`, `g:` or `l:f:INBOX:…`), so tapping opens the message. Graph is asked for immutable ids, the ones the app uses. An account seen for the first time only starts counting (an IMAP account notes the Inbox's UIDVALIDITY and last UID); one whose check fails tries again from where it was.
5. Shows the notifications it returns: one per message (sender, subject), or one per account for more than three ("5 new messages").
6. Fills the widgets, if there are any, with the same Google tokens.

Send later: mail that waits in Drafts (Gmail, personal Outlook, IMAP) also goes out while the app isn't open. `AndroidIntegration` hands the times it's due to `mobile_schedule_sends`, which keeps them in `background.json` and sets a one-time WorkManager job (`action0-send-later`, `Background.scheduleSend()`) for the earliest. The job runs `MailCheckWorker` too: while times are due, `background::check()` sends the due drafts (`crate::scheduled`: Gmail's raw draft without the marker through `drafts/send`, Graph's draft through `…/send` with its property cut down to the time, IMAP's through `imap::send_due()` over SMTP with a Sent copy), whether new mail is notified or not, and notifies "Sent your scheduled mail …". One mail's trouble doesn't keep the others: each is tried on its own. An SMTP server whose answer got lost may have sent the mail, so its draft loses the time (or, if that fails, is remembered as settled in `background.json`) and the notification says to check. Afterwards `Native.nextSend()` sets the job for the next time; a due time stays, tried ever more rarely (2 minutes at first), until a run got through every account without trouble, a day at most. Mail more than 30 minutes late is left for the app, which asks first. Exchange holds work accounts' mail itself.

Snooze uses the same job: `AndroidIntegration` adds every snoozed message's return time to the times it hands over, so the job runs when one is due. `background::check()` then also brings due snoozed mail back (`crate::scheduled::gmail_wake_due`, `graph_wake_due`, `imap::wake_due`): into the Inbox, unread and marked as back, exactly as the app does, and notifies "Back from snooze: …". The app shows it at the top of the Inbox when it's opened next.

The regular check and the job for scheduled mail can start at the same time, so `check()` runs one at a time. It keeps nothing of `background.json` from its start: at the end the file is read again and only the check's own parts are changed, so what the app set meanwhile stays. The file is replaced as a whole (written next to it, then renamed).

What the app showed isn't notified again: after every check of its own, and when it's left, `AndroidIntegration` hands the account's unread Inbox messages (the newest 100 of the cached lists) to `mobile_synced`, which adds them to the notified ones and moves the account's last check to now. A check that's running meanwhile keeps them.

`background.json` holds per account the last check time, up to 200 notified message ids and, for IMAP accounts, the Inbox's UIDVALIDITY and highest UID seen; no content. Accounts that are gone are dropped. Android has no IMAP IDLE: the app checks while open, the background check otherwise.

## Home screen widgets

Two widgets, **Inbox** (all inboxes or one account, all mail or only unread) and **Agenda** (today and the next 30 days of the ticked calendars). A tap on a row, the title or New opens the app there; there are no actions in the rows, since a widget can't offer Undo.

```
 app open:      WidgetFeed.tsx ── mobile_feed_widgets ──▶ widgets::put ──┐
                                                                         ▼
 app not open:  MailCheckWorker ──▶ Native.refreshWidgets ──▶ widgets::refresh ──▶ widgets.vault (encrypted)
                WidgetWorker (Refresh, a new widget) ──┘                 │
                                                                         ▼
 drawing:       Widgets.draw ──▶ Native.widgets ──▶ Feed ──▶ WidgetModel ──▶ WidgetViews, WidgetRows
```

**One file.** Everything the widgets show is in `widgets.vault` (`src-tauri/src/widgets.rs`), encrypted with the vault's key: the app's language and theme, every account (address, colour, unread count, whether its Inbox is split) and every ticked calendar. Messages (sender, subject, start of the text, time; the newest 25 per account, and the newest 25 unread ones if a widget shows only unread mail) and events (title, time, place, and a colour of their own) are in it only while a widget for them exists. When the last widget of a kind goes, `Widgets.changed()` calls `keepWidgets`, which removes them; an account that's removed goes with the app's next feed. The accounts and calendars are always there, so a new widget can fill itself without the app.

**The app's side.** `WidgetFeed` (`src/ui/android/`) hands over what the app has on screen or cached: each account's Inbox as single messages (Focused if it's split) and the events in the range the reminders use. It waits two seconds for changes to settle, and sends at once when the app is left. Content that isn't loaded is `null` and stays as it is in the file, and so do the calendars of sources that are still loading or need reconnecting (`waiting`). `widgets::put()` writes and draws only if something changed.

**The background's side.** `widgets::refresh()` loads the same from the servers: Gmail (known messages aren't fetched again, only their read state), Graph, IMAP (`imap::newest_inbox`), and Google's and Microsoft's calendars. Ids are the ones the app uses, so a tap finds the message or event. Repeating CalDAV and iCal events are only worked out in the app, so those calendars (`loader: "app"`) stay as the app last had them. One account's trouble leaves its rows; one that needs the user gets a line saying so. What the app hands over while a refresh runs is newer and wins.

**Kotlin.** `ActionWidget.kt` has the two `AppWidgetProvider`s; everything runs off the main thread (`goAsync`). `Widgets.kt` finds the widgets, reads the feed and draws them, and sets an inexact alarm for the next change that comes by itself (an event ends, midnight); it doesn't wake the phone. `WidgetModel.kt` works out the lines (merging, days, events over several days, what's over) without Android, so `WidgetModelTest` runs on the JVM: `./gradlew :tauri-plugin-action0:testDebugUnitTest` in `src-tauri/gen/android` after an Android build. `WidgetViews.kt` turns them into `RemoteViews`; `WidgetRows.kt` serves the lists through a `RemoteViewsService`, whose rows Android keeps in memory only (the AndroidX replacement writes them to disk unencrypted). `InboxWidgetSettings.kt` is the settings screen the launcher opens.

**Look.** With the system's theme the layouts' colours (`values`, `values-night`) follow the phone by themselves; a theme chosen in action0 is painted over them. Launchers reuse the views they have while the layout's id stays the same, so the painted ones have ids of their own (`values/layouts.xml`); otherwise painted colours would stay after going back to the system's theme. Texts are Android string resources, shown in action0's language; so are dates, through patterns for that language (`DateUtils` only knows the phone's).

**Taps.** Buttons have immutable pending intents. A list needs one mutable template that each row fills in; it names action0's own activity, so nobody can send it elsewhere. If Android had ended the app in the background, it brings the activity back with the intent that opened it first and delivers the tapped one right after, before the plugin is loaded; `MainActivity` drops the old one and keeps the new one for the plugin (notifications, `mailto:` and shares need that too).

The widgets are for the home screen only (`widgetCategory`; Android 16 needs `not_keyguard` to keep them off the lock screen, see `xml-v36`). The Refresh button doesn't wait for a network: offline it ends at once and the content stays. Mail back from snooze is listed by its original date, unlike in the app.

## Phone integration

- **Insets.** `MainActivity` draws edge to edge. The web view reports the status bar as `env(safe-area-inset-top)` but not the navigation bar or the keyboard, so the plugin watches the insets on the web view's parent (not on the web view, whose own listener computes the safe area) and sends what's covered at the bottom as the `insets` event. `android.ts` sets it as `--a0-system-bottom`, and `index.css` defines `--safe-bottom` as the larger of that and `env(safe-area-inset-bottom)`. Every bottom padding and fixed position uses `var(--safe-bottom)`, so the composer's bar sits above the keyboard.
- **Theme.** `AndroidIntegration` watches `data-theme` and the system's dark mode and calls `mobile.setTheme(dark, background)`: the bar icons switch between light and dark and the window background below the page matches it.
- **Back** goes through the web view's history (Tauri's `WryActivity` handles the Back gesture), which is the hash router's; at the start it leaves the app.
- **Incoming intents.** `mailto:` (VIEW, SENDTO) becomes `onCompose`; SEND/SEND_MULTIPLE becomes `onShare` (files copied into `cache/shared/<id>/` on a background thread, then read once with `mobile_read_shared`; only `content:` addresses of other apps are taken); `action0://open?account=…&message=…` from a notification becomes `onOpen`, and `AndroidIntegration` opens the message in its account's Inbox; so do the widgets' links (`openTarget()` in `android.ts` lists them). Intents before the UI listens wait in the plugin (`pending`).
- **Vibration.** `navigator.vibrate` (a swiped row that's far enough, a calendar event that's lifted) needs the `VIBRATE` permission in the plugin's manifest; Android grants it without asking.
- **Files.** Opening, sharing and saving go through the cache and a `FileProvider` (`${applicationId}.fileprovider`), so other apps get a temporary read grant to one file.
- **Spelling.** The Android web view doesn't always check spelling by default, so the editors set `spellcheck="true"` explicitly (from Settings → Writing). Android's spell checker (Settings → System → Keyboard → Spell checker) underlines, and tapping an underlined word shows its suggestions, "Add to dictionary" and "Delete".

## The Platform

`src/platform/native/android.ts` implements `Platform` with `kind: "android"`: `saveFile` (Save to…), `openFileLater` (open with another app), notifications (the permission; `show` does nothing, since the background check notifies and the app itself doesn't, so nothing comes twice), `print` (`mobile_print`; the print service renders the page while its dialog is open and says nothing when it closes, so `printNatively` in `src/platform/print.ts` resolves once the user is back in the page), `onCompose`, `onShare`, `onOpen`, and `mobile` (version, package and signature hash for the wizard, `share`, `checkForUpdate` against GitHub's latest release, `setTheme`, `configureBackground`, `synced`, `widgets`), and `vault` like the desktop app's ([desktop-app.md](desktop-app.md#vault-and-keychain)). Shared helpers (`invoke`, link handling, waiting for the first listener, file requests) are in `common.ts`.

In the UI, `AndroidIntegration` (`src/ui/android/`), the Settings section `AndroidSettings`, the attachments' Share button, and the Android texts of the Add account wizard (`googleAndroid`, `microsoftAndroid`) use it.

## Building, running and debugging

- `scripts/android-setup.sh [--emulator]` installs rustup (PATH untouched), JDK 21 and the Android SDK (platform 36, build-tools 36.1.0, NDK r29; with `--emulator` also the emulator, a Google Play system image and an AVD called `action0`) into the home folder. NDK r28 or newer is needed for Google Play's 16 KB pages.
- `scripts/android-env.sh` sets `ANDROID_HOME`, `NDK_HOME`, `JAVA_HOME` and PATH for one shell; `scripts/android.sh` runs `tauri android …` with it (`npm run android:dev`, `npm run android:build`). Gradle calls back into `npm run tauri`, so `package.json` has that script.
- Debug builds allow web view debugging: `adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof app.action0.mail)` and open `http://localhost:9333` (or chrome://inspect). `adb logcat | grep -iE "action0|Tauri"` shows the plugin calls.
- Intents can be tried with `adb shell am start`, e.g. a share: `-a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "…" -n app.action0.mail/.MainActivity`.
- `npm run container:android` builds a debug APK in Docker, without any of the above installed (`out/android/`; [Building in a container](building-and-deploying.md#building-in-a-container)). It can't run `android:dev`, which needs a device.
- CI's `android` job (not required) runs Clippy for `aarch64-linux-android`, builds a debug APK and runs the Kotlin unit tests; the release workflow builds the signed APK and AAB (see [releasing.md](releasing.md)). Both use `.github/actions/android-setup`.

## Limits

- No push: the background check runs when Android lets it (about every 15 minutes, less often in Doze), so notifications can be late. Event reminders only remind while the app is open.
- Phones without Google Play services can't add Google accounts.
- Microsoft tenants that require managed devices (Intune, Conditional Access through the broker) refuse the app; that would need MSAL with the broker.
- User-installed certificate authorities aren't trusted (Mozilla's roots only).
- Distributed as an APK on GitHub; from 2027 Google requires verified developers for apps installed outside the Play Store.
