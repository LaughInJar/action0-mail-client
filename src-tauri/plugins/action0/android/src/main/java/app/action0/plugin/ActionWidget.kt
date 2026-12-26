package app.action0.plugin

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle

/** The Inbox widget: the newest mail of all inboxes, or of one account. */
class InboxWidget : ActionWidget(WidgetKind.MAIL)

/** The Agenda widget: today's events and the next days'. */
class AgendaWidget : ActionWidget(WidgetKind.AGENDA)

/** What both widgets do when the system (or a tap on them) says something. */
abstract class ActionWidget(private val kind: WidgetKind) : AppWidgetProvider() {
  companion object {
    /** Draws the widgets again: an event ended, or the day did. */
    const val DRAW = "app.action0.widget.DRAW"

    /** Loads what they show (a tap on Refresh). */
    const val REFRESH = "app.action0.widget.REFRESH"
  }

  /** What this broadcast needs done (Android may put two into one). */
  private val work = mutableListOf<() -> Unit>()

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      DRAW,
      // Times and days look different now.
      Intent.ACTION_TIMEZONE_CHANGED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_LOCALE_CHANGED -> if (Widgets.any(context)) later { Widgets.draw(context) }
      REFRESH -> refresh(context)
      else -> super.onReceive(context, intent)
    }
    if (work.isEmpty()) return
    // Not on the main thread, and the system waits until it's done.
    val pending = goAsync()
    Thread {
      try {
        work.forEach { it() }
      } finally {
        pending.finish()
      }
    }.start()
  }

  private fun later(what: () -> Unit) {
    work.add(what)
  }

  private fun refresh(context: Context) {
    Widgets.loading = true
    Background.refreshWidgets(context)
    later { Widgets.draw(context) }
  }

  /** Also after a restart of the phone, and after an update of the app. */
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
    later { Widgets.draw(context) }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    manager: AppWidgetManager,
    id: Int,
    options: Bundle
  ) = later { Widgets.draw(context, kind, intArrayOf(id), Widgets.feed(context)) }

  /** The first widget of its kind: filled right away. */
  override fun onEnabled(context: Context) {
    Widgets.loading = true
    Background.refreshWidgets(context)
    later { Widgets.changed(context) }
  }

  override fun onDeleted(context: Context, ids: IntArray) {
    Widgets.forgetChoices(context, ids)
    later { Widgets.changed(context) }
  }
}
