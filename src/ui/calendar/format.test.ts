import { describe, expect, it } from "vitest";
import {
  asCalendarId,
  asEventId,
  type CalendarEvent,
} from "../../core/calendar";
import type { I18n } from "../../i18n/context";
import { parseDay } from "./dates";
import { shortTime, startTime } from "./format";

const event = (start: string, end: string): CalendarEvent => ({
  id: asEventId("e"),
  calendarId: asCalendarId("c"),
  title: "Event",
  start: { dateTime: new Date(start).toISOString() },
  end: { dateTime: new Date(end).toISOString() },
  attendees: [],
  status: "confirmed",
  recurring: false,
  organizedByMe: true,
});
const t = (locale: string) =>
  ({ locale, calendar: { allDay: "All day" } }) as I18n;

describe("startTime", () => {
  it("says when an event starts, like the whole range does", () => {
    const morning = event("2026-10-20T09:30", "2026-10-20T10:00");
    expect(startTime(morning, t("de-AT"))).toBe("09:30");
    expect(shortTime(morning, t("de-AT"))).toMatch(/^09:30/);
    // The range names the half of the day once, at its end.
    expect(startTime(morning, t("en-US"))).toMatch(/^9:30\sAM$/);
    expect(shortTime(morning, t("en-US"))).toMatch(/^9:30\s–\s10:00\sAM$/);
  });

  it("is all day in the middle of a longer event", () => {
    const long = event("2026-10-19T09:30", "2026-10-21T10:00");
    expect(startTime(long, t("en-US"), parseDay("2026-10-20"))).toBe("All day");
    expect(startTime(long, t("en-US"), parseDay("2026-10-19"))).toMatch(
      /^9:30\sAM$/,
    );
  });
});
