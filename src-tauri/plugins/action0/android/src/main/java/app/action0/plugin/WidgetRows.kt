package app.action0.plugin

import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** Fills the widgets' lists (the launcher asks for the rows it shows). */
class WidgetRows : RemoteViewsService() {
  companion object {
    const val KIND = "kind"
    const val WIDGET = "widget"
    const val WIDTH = "width"
  }

  override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Rows(
    applicationContext,
    WidgetKind.entries.find { it.name == intent.getStringExtra(KIND) } ?: WidgetKind.MAIL,
    intent.getIntExtra(WIDGET, 0),
    intent.getIntExtra(WIDTH, 0)
  )

  private class Rows(
    private val context: Context,
    private val kind: WidgetKind,
    private val widget: Int,
    private val width: Int
  ) : RemoteViewsFactory {
    private var choice = InboxChoice()
    private var views = WidgetViews(context, null)
    private var lines: List<Line> = emptyList()

    override fun onCreate() = Unit

    /** On a thread of its own: reading and decrypting the feed is fine here. */
    override fun onDataSetChanged() {
      choice = Widgets.choice(context, widget)
      views = WidgetViews(context, Widgets.feed(context), width)
      lines = views.lines(kind, choice)
    }

    override fun onDestroy() = Unit
    override fun getCount() = lines.size
    override fun getViewAt(position: Int): RemoteViews? =
      lines.getOrNull(position)?.let { views.line(it, choice) }

    override fun getLoadingView(): RemoteViews? = null

    /** The layouts of the lines: mail, day, today, event, note; each also painted. */
    override fun getViewTypeCount() = 10
    override fun getItemId(position: Int) = position.toLong()
    override fun hasStableIds() = false
  }
}
