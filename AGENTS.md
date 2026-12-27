# action0 mail client

A mail client built as a purely static web app (HTML, TypeScript, CSS) with no backend. It authenticates with OAuth in the browser and calls the provider's REST API directly. It exists because the Gmail web UI is a poor user experience, so UX quality is the point of the project.

## How we work (mandatory)

Every feature goes through these steps, one feature at a time. Never skip or merge steps.

1. **Plan**: discuss and plan the feature with the user. Wait for explicit approval.
2. **Code outline**: show the planned code changes, as a diff or a detailed outline with comments. Discuss, then wait for explicit approval.
3. **Implement**: build it, then ask the user to try it and wait until they confirm it works. With every request to test, include a recap: a checklist of everything to test, and for each item how best to test it (demo or real account, exact steps, what should happen). Call out what automated tests and the headless browser couldn't verify.
4. **Commit and push**: only after step 3 is confirmed. Work happens on a feature branch; push it and open a pull request. `main` is protected: CI (the `check` job) must pass, and the user merges.

Whenever a decision is needed from the user, offer multiple-choice options (`ask_question`) with the recommended option first (prefixed with `(Recommended)`). Never make the user type out an answer.

Once a decision is approved, record it under "Decisions log" in [`CLAUDE.md`](CLAUDE.md#decisions-log) so it persists across sessions and stays in sync with Claude Code and the links in `docs/`. If you change any core rule in this file, update `CLAUDE.md` as well.

## Roadmap

1. Gmail, read-only: Gmail REST API, `gmail.readonly` scope, Google Identity Services (GIS) token model.
2. Gmail features added one at a time: archive, move/label, compose, reply, search, and so on.
3. Exchange Online through Microsoft Graph: MSAL.js, SPA auth code flow with PKCE.
4. IMAP/SMTP (and CalDAV). Browsers can't open raw TCP connections, so these come only to the desktop and Android apps, through their native side, with no proxy (see the desktop app decisions). Keep the provider abstraction ready for such an adapter so it can be added without restructuring.

## Backlog

Features the user asked for, in order; each goes through the four steps when it's next. Remove an entry once its PR is merged.

_Empty at the moment._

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

The complete, authoritative Decisions log lives in [`CLAUDE.md`](CLAUDE.md#decisions-log) (~80 KB, referenced by `docs/`). It is intentionally **not** inlined or copied here because Antigravity caps single rule files at 24,000 bytes.

Before planning or modifying a feature area, read the relevant entries in `CLAUDE.md` (lines 83 onward) so existing approved decisions and UX constraints are respected. Do not duplicate the log here; append new approved decisions to `CLAUDE.md` instead.
