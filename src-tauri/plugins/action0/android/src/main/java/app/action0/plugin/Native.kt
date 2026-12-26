package app.action0.plugin

/**
 * The Rust side of the background check (`src-tauri/src/background.rs`) and
 * of the widgets (`src-tauri/src/widgets.rs`), through JNI.
 */
object Native {
  @Volatile private var loaded = false

  /** Loads the app's Rust library (a no-op if the app has already). */
  fun load() {
    if (!loaded) {
      System.loadLibrary("action0_lib")
      loaded = true
    }
  }

  /** The signed-in accounts: JSON `[{key, provider, email, scopes}]`. */
  @JvmStatic external fun accounts(dataDir: String, vaultKey: String): String

  /**
   * Checks for new mail. `googleTokens` is JSON `{accountKey: accessToken}`;
   * returns JSON `[{tag, title, body, url}]`, the notifications to show.
   */
  @JvmStatic external fun check(dataDir: String, vaultKey: String, googleTokens: String): String

  /** When the next job should send scheduled mail (epoch ms), or -1 for none. */
  @JvmStatic external fun nextSend(dataDir: String): Long

  /** What the widgets show, as JSON (see [Feed]); "" for nothing yet. */
  @JvmStatic external fun widgets(dataDir: String, vaultKey: String): String

  /**
   * Loads what the widgets show: `mail` and `agenda` say which widgets there
   * are, `unread` that an Inbox widget shows only unread mail. `google` is
   * JSON `{tokens: {accountKey: accessToken}, signIn: [accountKey]}`.
   */
  @JvmStatic external fun refreshWidgets(
    dataDir: String,
    vaultKey: String,
    google: String,
    mail: Boolean,
    agenda: Boolean,
    unread: Boolean
  )

  /** Forgets the mail and events no widget shows. */
  @JvmStatic external fun keepWidgets(
    dataDir: String,
    vaultKey: String,
    mail: Boolean,
    agenda: Boolean,
    unread: Boolean
  )
}
