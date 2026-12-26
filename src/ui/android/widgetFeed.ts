import {
  timeOf,
  type Calendar,
  type CalendarEvent,
  type EventColors,
  type EventTime,
} from "../../core/calendar";
import type { MessageSummary, ProviderType } from "../../core/model";
import { colorOfEvent, type CalendarSource } from "../../data/calendar";
import type { WidgetEvent, WidgetFeed, WidgetMail } from "../../platform/types";

/** Messages handed over per account (the native side keeps what a widget shows). */
const MAX_MAIL = 50;

/** Inbox messages as the Inbox widget shows them. */
export function widgetMail(messages: readonly MessageSummary[]): WidgetMail[] {
  return messages.slice(0, MAX_MAIL).map((message) => ({
    id: message.id,
    from: message.from?.name?.trim() || (message.from?.address ?? ""),
    subject: message.subject,
    snippet: message.snippet,
    received: Date.parse(message.receivedAt) || 0,
    unread: !message.flags.seen,
  }));
}

const when = (time: EventTime): number | string =>
  "date" in time ? time.date : Date.parse(time.dateTime) || 0;

/**
 * A calendar's events as the Agenda widget shows them: without cancelled and
 * declined ones, and with their own colours.
 */
export function widgetEvents(
  events: readonly CalendarEvent[],
  calendar: Calendar,
  colors: EventColors | undefined,
): WidgetEvent[] {
  return events
    .filter(
      (event) =>
        event.status !== "cancelled" && event.myResponse !== "declined",
    )
    .sort((a, b) => timeOf(a.start) - timeOf(b.start))
    .map((event) => {
      const color = colorOfEvent(event, calendar, colors);
      return {
        id: event.id,
        title: event.title.trim(),
        start: when(event.start),
        end: when(event.end),
        place: event.location?.trim() ?? "",
        ...(color === calendar.color ? {} : { color }),
      };
    });
}

/**
 * Who loads a source's events while the app isn't open: the background job
 * knows Google and Microsoft. Repeats of CalDAV and iCal events are only
 * worked out in the app.
 */
export function loaderOf(
  source: CalendarSource,
  account: ProviderType | undefined,
): WidgetFeed["calendars"][number]["loader"] {
  if (source.kind !== "account" || source.server) return "app";
  if (account === "gmail") return "google";
  return account === "microsoft" ? "microsoft" : "app";
}
