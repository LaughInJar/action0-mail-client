import { describe, expect, it } from "vitest";
import type { EventTime } from "./calendar";
import {
  moveLike,
  repeatOf,
  retimeRule,
  ruleOf,
  splitRule,
} from "./recurrence";

/** Thursday 22 October 2026, 10:00 in Vienna. */
const thursday: EventTime = {
  dateTime: "2026-10-22T08:00:00.000Z",
  timeZone: "Europe/Vienna",
};
const allDay: EventTime = { date: "2026-10-22" };

describe("repeat rules", () => {
  it("reads the kinds action0 creates, and calls everything else custom", () => {
    expect(repeatOf(undefined, thursday)).toBeNull();
    expect(repeatOf(["RRULE:FREQ=DAILY"], thursday)).toEqual({ kind: "daily" });
    expect(
      repeatOf(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"], thursday),
    ).toEqual({ kind: "weekdays" });
    expect(repeatOf(["RRULE:FREQ=WEEKLY;BYDAY=TH"], thursday)).toEqual({
      kind: "weekly",
    });
    expect(repeatOf(["RRULE:FREQ=WEEKLY"], thursday)).toEqual({
      kind: "weekly",
    });
    expect(repeatOf(["RRULE:FREQ=MONTHLY;BYMONTHDAY=22"], thursday)).toEqual({
      kind: "monthly",
    });
    expect(repeatOf(["RRULE:FREQ=YEARLY"], allDay)).toEqual({ kind: "yearly" });
    expect(
      repeatOf(["RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z;BYDAY=TH"], thursday),
    ).toEqual({ kind: "weekly", until: "2026-12-31" });
    expect(repeatOf(["RRULE:FREQ=DAILY;UNTIL=20261231"], allDay)).toEqual({
      kind: "daily",
      until: "2026-12-31",
    });
    for (const custom of [
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH",
      "RRULE:FREQ=WEEKLY;BYDAY=TU,TH",
      "RRULE:FREQ=MONTHLY;BYDAY=2TU",
      "RRULE:FREQ=DAILY;COUNT=5",
    ])
      expect(repeatOf([custom], thursday)).toEqual({ kind: "custom" });
    // Exceptions don't change the rule.
    expect(
      repeatOf(
        ["EXDATE;TZID=Europe/Vienna:20261029T100000", "RRULE:FREQ=DAILY"],
        thursday,
      ),
    ).toEqual({ kind: "daily" });
  });

  it("writes rules, ending at the end of the last day where the event is planned", () => {
    expect(ruleOf({ kind: "weekly" }, thursday)).toBe(
      "RRULE:FREQ=WEEKLY;BYDAY=TH",
    );
    expect(ruleOf({ kind: "weekdays", until: "2026-12-31" }, thursday)).toBe(
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261231T225959Z",
    );
    expect(ruleOf({ kind: "monthly", until: "2026-12-31" }, allDay)).toBe(
      "RRULE:FREQ=MONTHLY;UNTIL=20261231",
    );
    // Written rules read back as they were.
    expect(
      repeatOf(
        [ruleOf({ kind: "daily", until: "2027-01-15" }, thursday)],
        thursday,
      ),
    ).toEqual({ kind: "daily", until: "2027-01-15" });
  });

  it("splits a series before an occurrence, with what's left of a count", () => {
    const at: EventTime = {
      dateTime: "2026-11-05T09:00:00.000Z",
      timeZone: "Europe/Vienna",
    };
    const lines = [
      "RRULE:FREQ=WEEKLY;COUNT=10;BYDAY=TH",
      "EXDATE:20261029T090000Z",
    ];
    expect(splitRule(lines, at, 2)).toEqual({
      old: ["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20261105T085959Z", lines[1]],
      rest: ["RRULE:FREQ=WEEKLY;COUNT=8;BYDAY=TH", lines[1]],
    });
    expect(
      splitRule(["RRULE:FREQ=DAILY"], { date: "2026-11-01" }, 0).old,
    ).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261031"]);
  });

  it("follows a series' new day", () => {
    const friday: EventTime = {
      dateTime: "2026-10-23T08:00:00.000Z",
      timeZone: "Europe/Vienna",
    };
    expect(
      retimeRule(["RRULE:FREQ=WEEKLY;BYDAY=TH"], thursday, friday),
    ).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=FR"]);
    // Rules that don't name the day stay.
    expect(retimeRule(["RRULE:FREQ=DAILY"], thursday, friday)).toEqual([
      "RRULE:FREQ=DAILY",
    ]);
  });

  describe("moved by whole days", () => {
    const vienna = (dateTime: string): EventTime => ({
      dateTime,
      timeZone: "Europe/Vienna",
    });
    const monday = vienna("2026-10-19T08:00:00.000Z");
    const tuesday = vienna("2026-10-20T08:00:00.000Z");

    it("takes every weekday along, and back", () => {
      const moved = retimeRule(
        ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"],
        monday,
        tuesday,
      );
      expect(moved).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU,TH,SA"]);
      expect(retimeRule(moved ?? [], tuesday, monday)).toEqual([
        "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
      ]);
      expect(
        retimeRule(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"], monday, tuesday),
      ).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA"]);
    });

    it("moves the week's start with several days every other week", () => {
      expect(
        retimeRule(
          ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU"],
          monday,
          tuesday,
        ),
      ).toEqual(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,MO;WKST=TU"]);
    });

    it("knows the rules that can't move by a day, but by time", () => {
      for (const rule of [
        "RRULE:FREQ=MONTHLY;BYDAY=2TU",
        "RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=1,28",
        "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
      ]) {
        expect(retimeRule([rule], monday, tuesday)).toBeUndefined();
        expect(
          retimeRule([rule], monday, vienna("2026-10-19T09:00:00.000Z")),
        ).toEqual([rule]);
      }
      expect(
        retimeRule(["RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15"], monday, tuesday),
      ).toEqual(["RRULE:FREQ=MONTHLY;BYMONTHDAY=2,16"]);
      // Over the end of a month and a year.
      expect(
        retimeRule(
          ["RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31"],
          { date: "2026-12-31" },
          { date: "2027-01-01" },
        ),
      ).toEqual(["RRULE:FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1"]);
    });

    it("keeps the last occurrence, and a last day the user chose", () => {
      const later = vienna("2026-10-19T09:30:00.000Z");
      // Until the very time of the last occurrence (in winter time).
      expect(
        retimeRule(["RRULE:FREQ=WEEKLY;UNTIL=20261228T090000Z"], monday, later),
      ).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261228T103000Z"]);
      expect(
        retimeRule(["RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z"], monday, later),
      ).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z"]);
      // All-day events end on a day, timed ones at a time.
      expect(
        retimeRule(["RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z"], monday, {
          date: "2026-10-19",
        }),
      ).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261231"]);
      expect(
        retimeRule(
          ["RRULE:FREQ=WEEKLY;UNTIL=20261231"],
          { date: "2026-10-19" },
          monday,
        ),
      ).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261231T225959Z"]);
    });

    it("takes left-out and extra dates along", () => {
      expect(
        retimeRule(
          [
            "RRULE:FREQ=WEEKLY;BYDAY=MO",
            "EXDATE;TZID=Europe/Vienna:20261026T100000,20261102T100000",
            "RDATE:20261021T080000Z",
          ],
          monday,
          vienna("2026-10-20T09:00:00.000Z"),
        ),
      ).toEqual([
        "RRULE:FREQ=WEEKLY;BYDAY=TU",
        "EXDATE:20261027T100000Z,20261103T100000Z",
        "RDATE:20261022T090000Z",
      ]);
      expect(
        retimeRule(
          ["EXDATE;VALUE=DATE:20261026"],
          { date: "2026-10-19" },
          { date: "2026-10-18" },
        ),
      ).toEqual(["EXDATE;VALUE=DATE:20261025"]);
    });
  });

  it("moves by the clock, whatever daylight saving does in between", () => {
    const vienna = (dateTime: string): EventTime => ({
      dateTime,
      timeZone: "Europe/Vienna",
    });
    // A series since February (winter time), dragged in October (summer time).
    const start = vienna("2026-02-05T09:00:00.000Z");
    const from = vienna("2026-10-22T08:00:00.000Z");
    // By a week, across the change on 25 October: still 10:00.
    expect(moveLike(start, from, vienna("2026-10-29T09:00:00.000Z"))).toEqual(
      vienna("2026-02-12T09:00:00.000Z"),
    );
    // An hour later: 11:00 in February too.
    expect(moveLike(start, from, vienna("2026-10-22T09:00:00.000Z"))).toEqual(
      vienna("2026-02-05T10:00:00.000Z"),
    );
    // Before midnight: the day before.
    expect(moveLike(start, from, vienna("2026-10-21T21:30:00.000Z"))).toEqual(
      vienna("2026-02-04T22:30:00.000Z"),
    );
    // All-day to timed keeps the clock time in the other half of the year.
    expect(
      moveLike({ date: "2026-02-05" }, { date: "2026-10-22" }, from),
    ).toEqual(vienna("2026-02-05T09:00:00.000Z"));
    // An evening event that turns all-day stays on its day.
    expect(
      moveLike(
        vienna("2026-02-05T18:00:00.000Z"),
        vienna("2026-10-22T17:00:00.000Z"),
        { date: "2026-10-22" },
      ),
    ).toEqual({ date: "2026-02-05" });
  });

  it("moves a series' start like one of its occurrences moved", () => {
    const occurrence: EventTime = {
      dateTime: "2026-11-05T09:00:00.000Z",
      timeZone: "Europe/Vienna",
    };
    const later: EventTime = {
      dateTime: "2026-11-05T10:30:00.000Z",
      timeZone: "Europe/Vienna",
    };
    expect(moveLike(thursday, occurrence, later)).toEqual({
      dateTime: "2026-10-22T09:30:00.000Z",
      timeZone: "Europe/Vienna",
    });
    // To all-day: the series' own first day.
    expect(moveLike(thursday, occurrence, { date: "2026-11-05" })).toEqual({
      date: "2026-10-22",
    });
  });
});
