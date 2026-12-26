package app.action0.plugin

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import java.util.TimeZone

/** The two widgets. */
enum class WidgetKind(val provider: Class<out ActionWidget>) {
  MAIL(InboxWidget::class.java),
  AGENDA(AgendaWidget::class.java);

  fun component(context: Context) = ComponentName(context, provider)
}

/**
 * The home screen widgets: which there are, what they show (the feed Rust
 * keeps encrypted, see `src-tauri/src/widgets.rs`) and when they're drawn.
 */
object Widgets {
  private const val PREFERENCES = "action0-widgets"

  /** Told when the first widget of a kind comes, the last one goes, or one is set differently (the app, while it runs). */
  @Volatile var onChange: (() -> Unit)? = null

  /** The widgets are being filled: "Loading…" rather than "Nothing loaded". */
  @Volatile var loading = false

  fun ids(context: Context, kind: WidgetKind): IntArray =
    AppWidgetManager.getInstance(context)?.getAppWidgetIds(kind.component(context)) ?: intArrayOf()

  fun has(context: Context, kind: WidgetKind) = ids(context, kind).isNotEmpty()

  fun any(context: Context) = WidgetKind.entries.any { has(context, it) }

  /** An Inbox widget shows only unread mail. */
  fun hasUnread(context: Context) =
    ids(context, WidgetKind.MAIL).any { choice(context, it).unreadOnly }

  /** Whether the launcher lets action0 offer a widget. */
  fun canPin(context: Context) =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      AppWidgetManager.getInstance(context)?.isRequestPinAppWidgetSupported == true

  /** The kept feed (not on the main thread: it's decrypted). */
  fun feed(context: Context): Feed? = try {
    VaultKey.load(context)?.let { key ->
      Native.load()
      Feed.parse(Native.widgets(context.dataDir.absolutePath, key))
    }
  } catch (error: Exception) {
    // The Keystore fails for the moment: drawn again later.
    Log.w("action0", "The widgets can't be read", error)
    null
  }

  /** Draws every widget again (not on the main thread). */
  fun draw(context: Context) {
    val feed = feed(context)
    for (kind in WidgetKind.entries) draw(context, kind, ids(context, kind), feed)
    schedule(context, feed)
  }

  /** Draws some widgets of a kind. */
  fun draw(context: Context, kind: WidgetKind, ids: IntArray, feed: Feed?) {
    if (ids.isEmpty()) return
    val manager = AppWidgetManager.getInstance(context) ?: return
    for (id in ids) {
      val views = WidgetViews(context, feed, sizeOf(manager, id))
      manager.updateAppWidget(id, views.widget(kind, id, choice(context, id)))
    }
    @Suppress("DEPRECATION")
    manager.notifyAppWidgetViewDataChanged(ids, R.id.action0_widget_list)
  }

  private fun sizeOf(manager: AppWidgetManager, id: Int): Int =
    manager.getAppWidgetOptions(id)?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) ?: 0

  /** Draws again when an event ends or the day does (about then: no exact alarm). */
  private fun schedule(context: Context, feed: Feed?) {
    val alarms = context.getSystemService(AlarmManager::class.java) ?: return
    val tick = PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, AgendaWidget::class.java).setAction(ActionWidget.DRAW),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    if (!any(context)) {
      alarms.cancel(tick)
      return
    }
    val now = System.currentTimeMillis()
    // Doesn't wake the phone: it's in time when somebody looks.
    alarms.set(AlarmManager.RTC, WidgetModel.nextChange(feed, now, TimeZone.getDefault()), tick)
  }

  /**
   * A widget came, went or was set differently: what none shows any more is
   * forgotten, and the background job runs while there's one (not on the
   * main thread).
   */
  fun changed(context: Context) {
    Background.schedule(context)
    forget(context)
    onChange?.invoke()
  }

  /** Forgets the mail and events no widget shows. */
  fun forget(context: Context) {
    try {
      val key = VaultKey.load(context) ?: return
      Native.load()
      Native.keepWidgets(
        context.dataDir.absolutePath,
        key,
        has(context, WidgetKind.MAIL),
        has(context, WidgetKind.AGENDA),
        hasUnread(context)
      )
    } catch (error: Exception) {
      Log.w("action0", "The widgets' data can't be cleared", error)
    }
  }

  // What each Inbox widget is set to.

  fun choice(context: Context, id: Int): InboxChoice {
    val kept = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    return InboxChoice(kept.getString("account:$id", null), kept.getBoolean("unread:$id", false))
  }

  fun choose(context: Context, id: Int, choice: InboxChoice) {
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
      .putString("account:$id", choice.account)
      .putBoolean("unread:$id", choice.unreadOnly)
      .apply()
  }

  fun forgetChoices(context: Context, ids: IntArray) {
    val edit = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
    for (id in ids) edit.remove("account:$id").remove("unread:$id")
    edit.apply()
  }

  // Links into the app (read by `openTarget` in `src/platform/native/android.ts`).

  fun link(what: String, vararg parameters: Pair<String, String?>): Uri =
    Uri.Builder().scheme("action0").authority(what).apply {
      for ((name, value) in parameters) if (value != null) appendQueryParameter(name, value)
    }.build()

  /** Opens the app, at `link` if there's one. */
  fun open(context: Context, link: Uri?): PendingIntent = PendingIntent.getActivity(
    context,
    0,
    launch(context).apply { if (link != null) setAction(Intent.ACTION_VIEW).setData(link) },
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
  )

  /**
   * What a list's rows open: each row fills in its link. Mutable for that,
   * so it names action0's own activity: nobody can send it elsewhere.
   */
  fun openRow(context: Context): PendingIntent = PendingIntent.getActivity(
    context,
    1,
    launch(context),
    PendingIntent.FLAG_UPDATE_CURRENT or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
  )

  private fun launch(context: Context): Intent {
    val app = context.packageManager.getLaunchIntentForPackage(context.packageName)
    return Intent()
      .setComponent(app?.component ?: ComponentName(context.packageName, "app.action0.mail.MainActivity"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
  }
}
