// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  asCalendarId,
  asEventId,
  type CalendarEvent,
} from "../../core/calendar";
import { asMailboxId, asMessageId } from "../../core/ids";
import type { MessageSummary } from "../../core/model";
import type { CalendarSource } from "../../data/calendar";
import { loaderOf, widgetEvents, widgetMail } from "./widgetFeed";

const message = (
  id: string,
  change: Partial<MessageSummary> = {},
): MessageSummary => ({
  id: asMessageId(id),
  mailboxIds: [asMailboxId("inbox")],
  from: { name: "Anna", address: "anna@example.org" },
  to: [],
  subject: "Lunch",
  snippet: "Are you free",
  receivedAt: "2026-12-24T09:00:00Z",
  flags: { seen: false, flagged: false },
  hasAttachments: false,
  ...change,
});

const event = (
  id: string,
  change: Partial<CalendarEvent> = {},
): CalendarEvent => ({
  id: asEventId(id),
  calendarId: asCalendarId("c"),
  title: "Lunch",
  start: { dateTime: "2026-12-24T12:00:00+01:00" },
  end: { dateTime: "2026-12-24T13:00:00+01:00" },
  attendees: [],
  status: "confirmed",
  recurring: false,
  organizedByMe: true,
  ...change,
});

describe("widgetMail", () => {
  it("takes what a row shows, at most 50 messages", () => {
    const { from: _from, ...anonymous } = message("m3");
    expect(
      widgetMail([
        message("m1"),
        message("m2", {
          from: { address: "max@contoso.com" },
          flags: { seen: true, flagged: true },
        }),
        anonymous,
      ]),
    ).toEqual([
      {
        id: "m1",
        from: "Anna",
        subject: "Lunch",
        snippet: "Are you free",
        received: Date.parse("2026-12-24T09:00:00Z"),
        unread: true,
      },
      expect.objectContaining({ from: "max@contoso.com", unread: false }),
      expect.objectContaining({ from: "" }),
    ]);
    const many = Array.from({ length: 80 }, (_, n) => message(String(n)));
    expect(widgetMail(many)).toHaveLength(50);
  });
});

describe("widgetEvents", () => {
  it("leaves out cancelled and declined events and sorts by start", () => {
    expect(
      widgetEvents([
        event("late"),
        event("gone", { status: "cancelled" }),
        event("no", { myResponse: "declined" }),
        event("day", {
          title: " Off ",
          start: { date: "2026-12-24" },
          end: { date: "2026-12-25" },
          location: "Home",
        }),
      ]),
    ).toEqual([
      {
        id: "day",
        title: "Off",
        start: "2026-12-24",
        end: "2026-12-25",
        place: "Home",
      },
      {
        id: "late",
        title: "Lunch",
        start: Date.parse("2026-12-24T11:00:00Z"),
        end: Date.parse("2026-12-24T12:00:00Z"),
        place: "",
      },
    ]);
  });
});

describe("loaderOf", () => {
  const source = (change: Partial<CalendarSource>) =>
    ({ key: "a", kind: "account", label: "a", ...change }) as CalendarSource;

  it("names who loads events while the app isn't open", () => {
    expect(loaderOf(source({}), "gmail")).toBe("google");
    expect(loaderOf(source({}), "microsoft")).toBe("microsoft");
    expect(loaderOf(source({}), "imap")).toBe("app");
    expect(loaderOf(source({ kind: "ics" }), undefined)).toBe("app");
  });
});
