package app.action0.plugin

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.text.SpannableString
import android.text.Spanned
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.text.style.StyleSpan
import android.view.View
import android.widget.RemoteViews
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * How the widgets look: in the app's language, and in its theme. With the
 * system's theme the layouts' own colours do it (they follow the phone at
 * once); a theme chosen in action0 is painted over them. `width`: the
 * widget's, in dp.
 */
class WidgetViews(private val base: Context, private val feed: Feed?, private val width: Int = 0) {
  private val painted = feed?.theme == "light" || feed?.theme == "dark"

  /** The app's resources in its own language and theme. */
  private val context: Context = base.createConfigurationContext(
    Configuration(base.resources.configuration).apply {
      if (feed != null && feed.language.isNotEmpty()) setLocale(locale(feed.language))
      if (painted) {
        val night =
          if (feed?.theme == "dark") Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or night
      }
    }
  )

  /** The phone's locale if it speaks the language (de-AT: "Jänner"), else the language. */
  private fun locale(language: String): Locale {
    val locales = base.resources.configuration.locales
    return (0 until locales.size()).map { locales[it] }.find { it.language == language }
      ?: Locale(language)
  }

  /** `painted`: the same layout under its other number (see `layouts.xml`). */
  private fun views(layout: Int, painted: Int) =
    RemoteViews(base.packageName, if (this.painted) painted else layout)

  private fun RemoteViews.color(id: Int, color: Int) {
    if (painted) setTextColor(id, context.getColor(color))
  }

  /** The whole widget; its list is filled by [WidgetRows]. */
  fun widget(kind: WidgetKind, id: Int, choice: InboxChoice): RemoteViews {
    val views = views(R.layout.action0_widget, R.layout.action0_widget_painted)
    if (painted) {
      views.setInt(
        R.id.action0_widget,
        "setBackgroundResource",
        if (feed?.theme == "dark") R.drawable.action0_widget_dark else R.drawable.action0_widget_light
      )
      for (icon in listOf(R.id.action0_widget_new, R.id.action0_widget_refresh))
        views.setInt(icon, "setColorFilter", context.getColor(R.color.action0_widget_accent))
    }
    views.color(R.id.action0_widget_title, R.color.action0_widget_text)
    views.color(R.id.action0_widget_count, R.color.action0_widget_accent)
    views.color(R.id.action0_widget_empty, R.color.action0_widget_muted)
    val state = if (kind == WidgetKind.MAIL) inboxHeader(views, choice) else agendaHeader(views)
    views.setTextViewText(R.id.action0_widget_empty, emptyText(kind, state, choice))

    views.setOnClickPendingIntent(
      R.id.action0_widget_refresh,
      PendingIntent.getBroadcast(
        base,
        0,
        Intent(base, kind.provider).setAction(ActionWidget.REFRESH),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    )
    views.setContentDescription(R.id.action0_widget_refresh, context.getString(R.string.action0_widget_refresh))
    views.setViewVisibility(R.id.action0_widget_refresh, if (Widgets.loading) View.GONE else View.VISIBLE)
    views.setViewVisibility(R.id.action0_widget_progress, if (Widgets.loading) View.VISIBLE else View.GONE)
    if (feed == null) views.setOnClickPendingIntent(R.id.action0_widget_empty, Widgets.open(base, null))

    val rows = Intent(base, WidgetRows::class.java)
      .putExtra(WidgetRows.KIND, kind.name)
      .putExtra(WidgetRows.WIDGET, id)
      .putExtra(WidgetRows.WIDTH, width)
    // Extras don't tell intents apart, their address does.
    rows.data = Uri.parse(rows.toUri(Intent.URI_INTENT_SCHEME))
    @Suppress("DEPRECATION")
    views.setRemoteAdapter(R.id.action0_widget_list, rows)
    views.setEmptyView(R.id.action0_widget_list, R.id.action0_widget_empty)
    views.setPendingIntentTemplate(R.id.action0_widget_list, Widgets.openRow(base))
    return views
  }

  private fun inboxHeader(views: RemoteViews, choice: InboxChoice): ListState? {
    val view = feed?.let { WidgetModel.inbox(it, choice) }
    val title = when {
      view?.account != null -> view.account.email
      narrow -> context.getString(R.string.action0_widget_mail)
      (feed?.mail?.size ?: 0) > 1 -> context.getString(R.string.action0_widget_all_inboxes)
      else -> context.getString(R.string.action0_widget_inbox)
    }
    val unread = view?.unread ?: 0
    views.setTextViewText(R.id.action0_widget_title, title)
    views.setTextViewText(R.id.action0_widget_count, if (unread > 0) "$unread" else "")
    views.setContentDescription(
      R.id.action0_widget_header,
      if (unread > 0) "$title, ${context.resources.getQuantityString(R.plurals.action0_widget_unread, unread, unread)}"
      else title
    )
    val account = view?.account?.key
    views.setOnClickPendingIntent(
      R.id.action0_widget_header,
      Widgets.open(base, Widgets.link("inbox", "account" to account))
    )
    views.setOnClickPendingIntent(
      R.id.action0_widget_new,
      Widgets.open(base, Widgets.link("compose", "account" to account))
    )
    views.setImageViewResource(R.id.action0_widget_new, R.drawable.action0_widget_compose)
    views.setContentDescription(R.id.action0_widget_new, context.getString(R.string.action0_widget_new_mail))
    return view?.state
  }

  private fun agendaHeader(views: RemoteViews): ListState? {
    val now = System.currentTimeMillis()
    val zone = TimeZone.getDefault()
    views.setTextViewText(R.id.action0_widget_title, date(now, if (narrow) "MMMd" else "EEEEMMMMd"))
    views.setTextViewText(R.id.action0_widget_count, "")
    val today = WidgetModel.dateOf(now, zone)
    views.setOnClickPendingIntent(
      R.id.action0_widget_header,
      Widgets.open(base, Widgets.link("day", "date" to today))
    )
    views.setOnClickPendingIntent(
      R.id.action0_widget_new,
      Widgets.open(base, Widgets.link("new-event"))
    )
    views.setImageViewResource(R.id.action0_widget_new, R.drawable.action0_widget_add)
    views.setContentDescription(R.id.action0_widget_new, context.getString(R.string.action0_widget_new_event))
    return feed?.let { WidgetModel.agenda(it, now, zone).first }
  }

  /** Two cells wide or so: no room for the start of the text. */
  private val narrow = width in 1..219

  private fun emptyText(kind: WidgetKind, state: ListState?, choice: InboxChoice): String =
    context.getString(
      when (state) {
        null -> R.string.action0_widget_open_app
        ListState.NONE ->
          if (kind == WidgetKind.MAIL) R.string.action0_widget_no_account else R.string.action0_widget_no_calendars
        ListState.NOT_LOADED ->
          if (Widgets.loading) R.string.action0_widget_loading else R.string.action0_widget_not_loaded
        else -> when {
          kind == WidgetKind.AGENDA -> R.string.action0_widget_no_events
          choice.unreadOnly -> R.string.action0_widget_no_unread
          else -> R.string.action0_widget_no_mail
        }
      }
    )

  /** The lines a widget's list has. */
  fun lines(kind: WidgetKind, choice: InboxChoice): List<Line> {
    val feed = feed ?: return emptyList()
    return when (kind) {
      WidgetKind.MAIL -> WidgetModel.inbox(feed, choice).lines
      WidgetKind.AGENDA ->
        WidgetModel.agenda(feed, System.currentTimeMillis(), TimeZone.getDefault()).second
    }
  }

  fun line(line: Line, choice: InboxChoice): RemoteViews = when (line) {
    is Line.Mail -> mail(line, choice)
    is Line.DayHeading -> heading(line)
    is Line.Event -> event(line)
    is Line.MoreUnread -> note(
      context.resources.getQuantityString(R.plurals.action0_widget_more_unread, line.count, line.count),
      Widgets.link("inbox", "account" to choice.account)
    )
    is Line.SignIn -> note(context.getString(R.string.action0_widget_sign_in, line.name), null)
    Line.OpenApp -> note(context.getString(R.string.action0_widget_some_calendars), null)
  }

  private fun RemoteViews.opens(id: Int, link: Uri?) {
    // The fill-in brings the action too: the template has none.
    setOnClickFillInIntent(
      id,
      Intent(if (link == null) Intent.ACTION_MAIN else Intent.ACTION_VIEW).apply { data = link }
    )
  }

  private fun mail(line: Line.Mail, choice: InboxChoice): RemoteViews {
    val row = line.row
    val views = views(R.layout.action0_widget_mail, R.layout.action0_widget_mail_painted)
    val subject = row.subject.ifBlank { context.getString(R.string.action0_widget_no_subject) }
    views.setTextViewText(R.id.action0_widget_from, strong(row.from, row.unread))
    views.setTextViewText(R.id.action0_widget_subject, strong(subject, row.unread))
    views.setTextViewText(R.id.action0_widget_time, time(row.received))
    views.setTextViewText(R.id.action0_widget_snippet, row.snippet)
    views.setViewVisibility(
      R.id.action0_widget_snippet,
      if (narrow || row.snippet.isEmpty()) View.GONE else View.VISIBLE
    )
    views.color(R.id.action0_widget_from, R.color.action0_widget_text)
    views.color(R.id.action0_widget_subject, R.color.action0_widget_text)
    views.color(R.id.action0_widget_time, R.color.action0_widget_muted)
    views.color(R.id.action0_widget_snippet, R.color.action0_widget_muted)
    // Whose mail it is matters only among several.
    val several = choice.account == null && (feed?.mail?.size ?: 0) > 1
    bar(views, if (several) line.account.color else null)
    views.setContentDescription(
      R.id.action0_widget_row,
      listOfNotNull(
        if (row.unread) context.getString(R.string.action0_widget_is_unread) else null,
        row.from,
        subject,
        time(row.received)
      ).joinToString(", ")
    )
    views.opens(
      R.id.action0_widget_row,
      Widgets.link(
        "open",
        "account" to line.account.key,
        "message" to row.id,
        // Back leads to the list the widget shows.
        "all" to if (several) "1" else null
      )
    )
    return views
  }

  private fun heading(line: Line.DayHeading): RemoteViews {
    val today = DateUtils.isToday(line.day)
    val views =
      if (today) views(R.layout.action0_widget_today, R.layout.action0_widget_today_painted)
      else views(R.layout.action0_widget_day, R.layout.action0_widget_day_painted)
    val text = when {
      today && line.empty -> context.getString(R.string.action0_widget_nothing_today)
      today -> context.getString(R.string.action0_widget_today)
      else -> date(line.day, if (narrow) "EEEMMMd" else "EEEEMMMMd")
    }
    views.setTextViewText(R.id.action0_widget_day, text)
    views.color(
      R.id.action0_widget_day,
      if (today) R.color.action0_widget_accent else R.color.action0_widget_muted
    )
    views.opens(R.id.action0_widget_row, Widgets.link("day", "date" to line.date))
    return views
  }

  private fun event(line: Line.Event): RemoteViews {
    val event = line.event
    val views = views(R.layout.action0_widget_event, R.layout.action0_widget_event_painted)
    val title = event.title.ifBlank { context.getString(R.string.action0_widget_no_title) }
    val time = when (val time = line.time) {
      EventTime.AllDay -> context.getString(R.string.action0_widget_all_day)
      is EventTime.From -> if (time.end == null) clock(time.start) else "${clock(time.start)} – ${clock(time.end)}"
      is EventTime.Until -> context.getString(R.string.action0_widget_until, clock(time.end))
    }
    val details = if (event.place.isBlank()) time else "$time · ${event.place}"
    views.setTextViewText(R.id.action0_widget_event, title)
    views.setTextViewText(R.id.action0_widget_details, details)
    views.color(R.id.action0_widget_event, R.color.action0_widget_text)
    views.color(R.id.action0_widget_details, R.color.action0_widget_muted)
    bar(views, event.color ?: line.calendar.color)
    views.setContentDescription(R.id.action0_widget_row, "$title, $details")
    views.opens(
      R.id.action0_widget_row,
      Widgets.link(
        "event",
        "source" to line.calendar.source,
        "event" to event.id,
        "date" to line.date
      )
    )
    return views
  }

  private fun note(text: String, link: Uri?): RemoteViews {
    val views = views(R.layout.action0_widget_note, R.layout.action0_widget_note_painted)
    views.setTextViewText(R.id.action0_widget_note, text)
    views.color(R.id.action0_widget_note, R.color.action0_widget_accent)
    views.opens(R.id.action0_widget_row, link)
    return views
  }

  /** The coloured bar at a row's left edge (none for null). */
  private fun bar(views: RemoteViews, color: String?) {
    val parsed = try {
      color?.let(Color::parseColor)
    } catch (_: IllegalArgumentException) {
      null
    }
    views.setInt(R.id.action0_widget_bar, "setColorFilter", parsed ?: Color.TRANSPARENT)
    views.setViewVisibility(R.id.action0_widget_bar, if (color == null) View.INVISIBLE else View.VISIBLE)
  }

  private fun strong(text: String, bold: Boolean): CharSequence =
    if (!bold) text
    else SpannableString(text).apply {
      setSpan(StyleSpan(Typeface.BOLD), 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

  private fun clock(time: Long): String = DateFormat.getTimeFormat(context).format(Date(time))

  /** A date with the given parts, in the app's language ([DateUtils] only knows the phone's). */
  private fun date(time: Long, parts: String): String {
    val locale = context.resources.configuration.locales[0]
    return SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, parts), locale).format(Date(time))
  }

  /** Today's mail with its time, older with its day, and with its year if that's another one. */
  private fun time(time: Long): String {
    if (DateUtils.isToday(time)) return clock(time)
    val year = Calendar.getInstance().get(Calendar.YEAR)
    val other = Calendar.getInstance().apply { timeInMillis = time }.get(Calendar.YEAR) != year
    return date(time, if (other) "yMMMd" else "MMMd")
  }
}
