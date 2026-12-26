package app.action0.plugin

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

// What the home screen widgets show, worked out from the feed Rust keeps
// (`src-tauri/src/widgets.rs`). Nothing here needs Android, so it's tested
// on its own (`WidgetModelTest`).

/** The kept feed. */
data class Feed(
  /** "en" or "de". */
  val language: String,
  /** "system", "light" or "dark". */
  val theme: String,
  val mail: List<MailBox>,
  val calendars: List<CalendarBox>
) {
  companion object {
    /** Reads Rust's JSON; null for none ("") or one that can't be read. */
    fun parse(json: String): Feed? {
      if (json.isEmpty()) return null
      return try {
        val feed = JSONObject(json)
        val look = feed.getJSONObject("look")
        Feed(
          language = look.optString("language"),
          theme = look.optString("theme"),
          mail = feed.getJSONArray("mail").objects().map(MailBox::of),
          calendars = feed.getJSONArray("calendars").objects().map(CalendarBox::of)
        )
      } catch (_: org.json.JSONException) {
        null
      }
    }
  }
}

/** An account's Inbox. */
data class MailBox(
  val key: String,
  val email: String,
  val color: String,
  val unread: Int,
  /** Newest first; null: not loaded yet. */
  val rows: List<MailRow>?,
  /** The account needs reconnecting. */
  val signIn: Boolean
) {
  companion object {
    fun of(json: JSONObject) = MailBox(
      key = json.getString("key"),
      email = json.optString("email"),
      color = json.optString("color"),
      unread = json.optInt("unread"),
      rows = json.optJSONArray("rows")?.objects()?.map(MailRow::of),
      signIn = json.optBoolean("signIn")
    )
  }
}

data class MailRow(
  val id: String,
  val from: String,
  val subject: String,
  val snippet: String,
  val received: Long,
  val unread: Boolean
) {
  companion object {
    fun of(json: JSONObject) = MailRow(
      id = json.getString("id"),
      from = json.optString("from"),
      subject = json.optString("subject"),
      snippet = json.optString("snippet"),
      received = json.optLong("received"),
      unread = json.optBoolean("unread")
    )
  }
}

/** A ticked calendar. */
data class CalendarBox(
  val source: String,
  val label: String,
  val color: String,
  /** Only the app loads its events (CalDAV, iCal). */
  val appOnly: Boolean,
  /** Null: not loaded yet. */
  val events: List<EventRow>?,
  val signIn: Boolean
) {
  companion object {
    fun of(json: JSONObject) = CalendarBox(
      source = json.getString("source"),
      label = json.optString("label"),
      color = json.optString("color"),
      appOnly = json.optString("loader") == "app",
      events = json.optJSONArray("events")?.objects()?.map(EventRow::of),
      signIn = json.optBoolean("signIn")
    )
  }
}

/** When an event starts or ends: an instant, or a day of an all-day event (an end is exclusive). */
sealed interface Moment {
  data class At(val time: Long) : Moment

  /** "2026-12-24". */
  data class Day(val date: String) : Moment

  companion object {
    fun of(value: Any): Moment = if (value is Number) At(value.toLong()) else Day(value.toString())
  }
}

data class EventRow(
  val id: String,
  val title: String,
  val start: Moment,
  val end: Moment,
  val place: String,
  /** "#rrggbb", if it isn't its calendar's. */
  val color: String? = null
) {
  companion object {
    fun of(json: JSONObject) = EventRow(
      id = json.getString("id"),
      title = json.optString("title"),
      start = Moment.of(json.get("start")),
      end = Moment.of(json.get("end")),
      place = json.optString("place"),
      color = json.optString("color").ifEmpty { null }
    )
  }
}

private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }

/** What an Inbox widget is set to. */
data class InboxChoice(
  /** The account's id; null: all inboxes. */
  val account: String? = null,
  val unreadOnly: Boolean = false
)

/** A line of a widget's list. */
sealed interface Line {
  data class Mail(val account: MailBox, val row: MailRow) : Line

  /** More unread messages than are kept. */
  data class MoreUnread(val count: Int) : Line

  /** A day of the agenda (its start); `empty`: nothing (more) on it. */
  data class DayHeading(val day: Long, val date: String, val empty: Boolean) : Line
  data class Event(
    val calendar: CalendarBox,
    val event: EventRow,
    /** The day it's listed on. */
    val date: String,
    val time: EventTime
  ) : Line

  /** An account or calendar source that needs reconnecting. */
  data class SignIn(val name: String) : Line

  /** Some calendars only load in the app, and haven't yet. */
  data object OpenApp : Line
}

/** What an event shows as its time on a day. */
sealed interface EventTime {
  data object AllDay : EventTime

  /** Starts (and maybe ends) that day; `end` null: later than that day. */
  data class From(val start: Long, val end: Long?) : EventTime

  /** Started before that day. */
  data class Until(val end: Long) : EventTime
}

/** What an Inbox widget shows. */
data class InboxView(
  /** The account it's set to; null: all inboxes. */
  val account: MailBox?,
  val unread: Int,
  val lines: List<Line>,
  val state: ListState
)

/** Why a list is empty, or that it isn't. */
enum class ListState { FILLED, EMPTY, NOT_LOADED, NONE }

object WidgetModel {
  /** Messages an Inbox widget shows. */
  const val MAX_MAIL = 25

  /** Days the agenda covers, today included. */
  const val DAYS = 31

  fun inbox(feed: Feed, choice: InboxChoice): InboxView {
    val account = feed.mail.find { it.key == choice.account }
    // An account that's gone: the widget goes back to all inboxes.
    val boxes = if (account == null) feed.mail else listOf(account)
    val mail = boxes
      .flatMap { box -> box.rows.orEmpty().map { Line.Mail(box, it) } }
      .filter { !choice.unreadOnly || it.row.unread }
      .sortedByDescending { it.row.received }
      .take(MAX_MAIL)
    val unread = boxes.sumOf { it.unread }
    val more = if (choice.unreadOnly) unread - mail.size else 0
    val signIns = boxes.filter { it.signIn }.map { Line.SignIn(it.email) }
    val loaded = boxes.any { it.rows != null }
    return InboxView(
      account = account,
      unread = unread,
      lines = signIns + mail +
        (if (more > 0 && loaded) listOf(Line.MoreUnread(more)) else emptyList()),
      state = when {
        feed.mail.isEmpty() -> ListState.NONE
        mail.isNotEmpty() || more > 0 && loaded || signIns.isNotEmpty() -> ListState.FILLED
        loaded -> ListState.EMPTY
        else -> ListState.NOT_LOADED
      }
    )
  }

  /** The agenda's lines at `now`: today (without what's over) and the days with events after it. */
  fun agenda(feed: Feed, now: Long, zone: TimeZone): Pair<ListState, List<Line>> {
    if (feed.calendars.isEmpty()) return ListState.NONE to emptyList()
    val events = feed.calendars.flatMap { calendar ->
      calendar.events.orEmpty().map { calendar to it }
    }
    val days = (0 until DAYS).flatMap { ahead ->
      val start = dayStart(now, zone, ahead)
      val end = dayStart(now, zone, ahead + 1)
      val date = dateOf(start, zone)
      val listed = events
        .mapNotNull { (calendar, event) ->
          timeOn(event, date, start, end, now)?.let { Line.Event(calendar, event, date, it) }
        }
        .sortedWith(compareBy({ it.time !is EventTime.AllDay }, { startOf(it.event, zone) }))
      when {
        listed.isNotEmpty() -> listOf(Line.DayHeading(start, date, empty = false)) + listed
        ahead == 0 -> listOf(Line.DayHeading(start, date, empty = true))
        else -> emptyList()
      }
    }
    val notes = feed.calendars.filter { it.signIn }.map { it.label }.distinct()
      .map { Line.SignIn(it) }
    val waiting = feed.calendars.any { it.appOnly && it.events == null }
    val loaded = feed.calendars.any { it.events != null }
    // Today's heading alone says nothing.
    val filled = days.size > 1
    val extra = notes + (if (waiting) listOf(Line.OpenApp) else emptyList())
    return when {
      filled -> ListState.FILLED to notes + days + (if (waiting) listOf(Line.OpenApp) else emptyList())
      extra.isNotEmpty() -> ListState.FILLED to extra
      loaded -> ListState.EMPTY to emptyList()
      else -> ListState.NOT_LOADED to emptyList()
    }
  }

  /** When the widgets change by themselves: the next event of today is over, or the day is. */
  fun nextChange(feed: Feed?, now: Long, zone: TimeZone): Long {
    val tomorrow = dayStart(now, zone, 1)
    val end = feed?.calendars.orEmpty()
      .flatMap { it.events.orEmpty() }
      .mapNotNull { (it.end as? Moment.At)?.time }
      .filter { it in (now + 1) until tomorrow }
      .minOrNull()
    return end ?: tomorrow
  }

  /** What `event` shows on the day from `start` to `end`; null: it isn't on it, or over by `now`. */
  private fun timeOn(event: EventRow, date: String, start: Long, end: Long, now: Long): EventTime? {
    val from = event.start
    val to = event.end
    if (from is Moment.Day && to is Moment.Day) {
      // An end before the day after the start still means one day.
      val on = from.date == date || (from.date < date && date < to.date)
      return if (on) EventTime.AllDay else null
    }
    if (from !is Moment.At || to !is Moment.At) return null
    val takesTime = to.time > from.time
    val over = if (takesTime) to.time <= now else to.time < now
    if (from.time >= end || over) return null
    return when {
      from.time >= start -> EventTime.From(from.time, to.time.takeIf { takesTime && it <= end })
      to.time <= start -> null
      to.time < end -> EventTime.Until(to.time)
      else -> EventTime.AllDay
    }
  }

  private fun startOf(event: EventRow, zone: TimeZone): Long = when (val start = event.start) {
    is Moment.At -> start.time
    is Moment.Day -> dayOf(start.date, zone)
  }

  /** Midnight `ahead` days after the day `time` is on (days with a clock change included). */
  fun dayStart(time: Long, zone: TimeZone, ahead: Int = 0): Long =
    Calendar.getInstance(zone).run {
      timeInMillis = time
      add(Calendar.DAY_OF_MONTH, ahead)
      set(Calendar.HOUR_OF_DAY, 0)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
      timeInMillis
    }

  /** "2026-12-24" of the day `time` is on. */
  fun dateOf(time: Long, zone: TimeZone): String =
    Calendar.getInstance(zone).run {
      timeInMillis = time
      String.format(
        java.util.Locale.ROOT,
        "%04d-%02d-%02d",
        get(Calendar.YEAR),
        get(Calendar.MONTH) + 1,
        get(Calendar.DAY_OF_MONTH)
      )
    }

  private fun dayOf(date: String, zone: TimeZone): Long {
    val (year, month, day) = date.split('-').mapNotNull { it.toIntOrNull() }
      .takeIf { it.size == 3 } ?: return 0
    return Calendar.getInstance(zone).run {
      clear()
      set(year, month - 1, day)
      timeInMillis
    }
  }
}
