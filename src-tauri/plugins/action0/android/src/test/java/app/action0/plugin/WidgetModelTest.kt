package app.action0.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.TimeZone

class WidgetModelTest {
  private val vienna = TimeZone.getTimeZone("Europe/Vienna")

  /** 2026-12-26 13:00 in Vienna. */
  private val now = 1_798_286_400_000L
  private val hour = 3_600_000L

  private fun row(id: String, received: Long, unread: Boolean = true) =
    MailRow(id, "Anna", "Subject", "Hi", received, unread)

  private fun box(key: String, unread: Int, vararg rows: MailRow) =
    MailBox(key, "$key@example.com", "#2563eb", unread, rows.toList(), false)

  private fun event(id: String, start: Moment, end: Moment) = EventRow(id, id, start, end, "")

  private fun timed(id: String, start: Long, end: Long) =
    event(id, Moment.At(start), Moment.At(end))

  private fun calendar(vararg events: EventRow) =
    CalendarBox("a", "a@example.com", "#039be5", false, events.toList(), false)

  private fun feed(mail: List<MailBox> = emptyList(), calendars: List<CalendarBox> = emptyList()) =
    Feed("de", "system", mail, calendars)

  private fun ids(lines: List<Line>) = lines.map { line ->
    when (line) {
      is Line.Mail -> line.row.id
      is Line.MoreUnread -> "+${line.count}"
      is Line.DayHeading -> line.date + if (line.empty) " (empty)" else ""
      is Line.Event -> line.event.id
      is Line.SignIn -> "sign in ${line.name}"
      Line.OpenApp -> "open"
    }
  }

  private fun agenda(vararg events: EventRow) =
    WidgetModel.agenda(feed(calendars = listOf(calendar(*events))), now, vienna)

  @Test
  fun readsWhatRustKeeps() {
    val json = """{"look":{"language":"de","theme":"dark"},
      "mail":[{"key":"a","email":"a@x.org","color":"#2563eb","focused":false,"unread":2,
        "rows":[{"id":"m1","from":"Anna","subject":"Hi","snippet":"…","received":5,"unread":true}],
        "signIn":true,"updated":7},
        {"key":"b","email":"b@x.org","color":"#16a34a","unread":0,"rows":null,"signIn":false}],
      "calendars":[{"source":"a","label":"a@x.org","id":"c","color":"#039be5","loader":"app",
        "events":[{"id":"e1","title":"Lunch","start":5,"end":9,"place":"Café","color":"#d50000"},
          {"id":"e2","title":"Off","start":"2026-12-26","end":"2026-12-27"}],"signIn":false}]}"""
    val feed = Feed.parse(json)!!
    assertEquals("dark", feed.theme)
    assertEquals(MailRow("m1", "Anna", "Hi", "…", 5, true), feed.mail[0].rows!![0])
    assertEquals(true, feed.mail[0].signIn)
    assertNull(feed.mail[1].rows)
    assertEquals(true, feed.calendars[0].appOnly)
    assertEquals(Moment.At(9), feed.calendars[0].events!![0].end)
    assertEquals(Moment.Day("2026-12-26"), feed.calendars[0].events!![1].start)
    assertEquals("", feed.calendars[0].events!![1].place)
    assertEquals("#d50000", feed.calendars[0].events!![0].color)
    assertNull(feed.calendars[0].events!![1].color)
    assertNull(Feed.parse(""))
    assertNull(Feed.parse("{"))
  }

  @Test
  fun mergesInboxesByDate() {
    val feed = feed(
      listOf(
        box("a", 1, row("a2", 40), row("a1", 10, unread = false)),
        box("b", 1, row("b1", 30))
      )
    )
    val all = WidgetModel.inbox(feed, InboxChoice())
    assertEquals(listOf("a2", "b1", "a1"), ids(all.lines))
    assertEquals(2, all.unread)
    val one = WidgetModel.inbox(feed, InboxChoice("b"))
    assertEquals(listOf("b1"), ids(one.lines))
    assertEquals("b@example.com", one.account?.email)
    // An account that's gone: all of them.
    assertNull(WidgetModel.inbox(feed, InboxChoice("gone")).account)
  }

  @Test
  fun showsOnlyUnreadMailAndHowMuchMoreThereIs() {
    val feed = feed(listOf(box("a", 4, row("a2", 40), row("a1", 10, unread = false), row("a0", 5))))
    val view = WidgetModel.inbox(feed, InboxChoice(unreadOnly = true))
    assertEquals(listOf("a2", "a0", "+2"), ids(view.lines))
    val read = feed(listOf(box("a", 0, row("a1", 10, unread = false))))
    assertEquals(ListState.EMPTY, WidgetModel.inbox(read, InboxChoice(unreadOnly = true)).state)
  }

  @Test
  fun saysWhyAnInboxIsEmpty() {
    assertEquals(ListState.NONE, WidgetModel.inbox(feed(), InboxChoice()).state)
    val waiting = MailBox("a", "a@x.org", "#000000", 0, null, false)
    assertEquals(
      ListState.NOT_LOADED,
      WidgetModel.inbox(feed(listOf(waiting)), InboxChoice()).state
    )
    val signedOut = WidgetModel.inbox(feed(listOf(waiting.copy(signIn = true))), InboxChoice())
    assertEquals(listOf("sign in a@x.org"), ids(signedOut.lines))
  }

  @Test
  fun listsTodayWithoutWhatIsOverAndTheDaysAfter() {
    val (state, lines) = agenda(
      timed("over", now - 2 * hour, now),
      timed("running", now - hour, now + hour),
      timed("tomorrow", now + 24 * hour, now + 25 * hour),
      event("off", Moment.Day("2026-12-27"), Moment.Day("2026-12-28")),
      timed("too late", now + 40 * 24 * hour, now + 41 * 24 * hour)
    )
    assertEquals(ListState.FILLED, state)
    assertEquals(
      listOf("2026-12-26", "running", "2026-12-27", "off", "tomorrow"),
      ids(lines)
    )
  }

  @Test
  fun showsEventsOverSeveralDaysOnEachOfThem() {
    // From today 23:00 to the day after tomorrow 10:00 in Vienna.
    val trip = timed("trip", now + 10 * hour, now + 45 * hour)
    val (_, lines) = agenda(trip, event("days", Moment.Day("2026-12-25"), Moment.Day("2026-12-28")))
    assertEquals(
      listOf("2026-12-26", "days", "trip", "2026-12-27", "days", "trip", "2026-12-28", "trip"),
      ids(lines)
    )
    assertEquals(
      listOf(
        EventTime.From(now + 10 * hour, null),
        EventTime.AllDay,
        EventTime.Until(now + 45 * hour)
      ),
      lines.filterIsInstance<Line.Event>().filter { it.event.id == "trip" }.map { it.time }
    )
  }

  @Test
  fun saysWhenNothingIsLeftToday() {
    val (_, lines) = agenda(timed("tomorrow", now + 24 * hour, now + 25 * hour))
    assertEquals(listOf("2026-12-26 (empty)", "2026-12-27", "tomorrow"), ids(lines))
    assertEquals(ListState.EMPTY, agenda().first)
    assertEquals(ListState.NONE, WidgetModel.agenda(feed(), now, vienna).first)
  }

  @Test
  fun namesCalendarsThatNeedTheApp() {
    val ics = CalendarBox("ics:1", "Holidays", "#000000", true, null, false)
    val out = calendar().copy(events = null, signIn = true)
    val (state, lines) = WidgetModel.agenda(feed(calendars = listOf(ics, out, out)), now, vienna)
    assertEquals(ListState.FILLED, state)
    assertEquals(listOf("sign in a@example.com", "open"), ids(lines))
  }

  @Test
  fun changesWhenAnEventEndsOrTheDayDoes() {
    val feed = feed(
      calendars = listOf(
        calendar(timed("a", now - hour, now + 2 * hour), timed("b", now, now + hour))
      )
    )
    assertEquals(now + hour, WidgetModel.nextChange(feed, now, vienna))
    val midnight = now + 11 * hour
    assertEquals(midnight, WidgetModel.nextChange(feed, now + 5 * hour, vienna))
    assertEquals(midnight, WidgetModel.nextChange(null, now, vienna))
  }

  @Test
  fun daysWithAClockChangeKeepTheirLength() {
    // 2026-03-28 12:00 in Vienna; the clocks change on the 29th.
    val before = 1_774_695_600_000L
    val change = WidgetModel.dayStart(before, vienna, 1)
    assertEquals("2026-03-29", WidgetModel.dateOf(change, vienna))
    assertEquals(23 * hour, WidgetModel.dayStart(before, vienna, 2) - change)
  }
}
