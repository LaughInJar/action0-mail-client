import { describe, expect, it } from "vitest";
import { plannedBefore, retimeGraph, type GraphRecurrence } from "./recurrence";

const series = (
  pattern: NonNullable<GraphRecurrence["pattern"]>,
  startDate: string,
): GraphRecurrence => ({ pattern, range: { type: "noEnd", startDate } });

describe("Outlook's recurrence", () => {
  it("counts what a series planned before a day, whatever was deleted", () => {
    const count = (
      pattern: NonNullable<GraphRecurrence["pattern"]>,
      start: string,
      day: string,
    ) => plannedBefore(series(pattern, start), day);
    expect(count({ type: "daily" }, "2026-10-01", "2026-10-11")).toBe(10);
    expect(
      count({ type: "daily", interval: 3 }, "2026-10-01", "2026-10-11"),
    ).toBe(4);
    // Mondays and Sundays every other week, weeks starting on Monday.
    const weekly = {
      type: "weekly",
      interval: 2,
      daysOfWeek: ["monday", "sunday"],
      firstDayOfWeek: "monday",
    };
    expect(count(weekly, "2026-10-19", "2026-10-26")).toBe(2);
    expect(count(weekly, "2026-10-19", "2026-11-02")).toBe(2);
    expect(count(weekly, "2026-10-19", "2026-11-03")).toBe(3);
    // The 31st is the last day of shorter months.
    expect(
      count(
        { type: "absoluteMonthly", dayOfMonth: 31 },
        "2026-01-31",
        "2026-05-01",
      ),
    ).toBe(4);
    expect(
      count(
        { type: "relativeMonthly", index: "last", daysOfWeek: ["friday"] },
        "2026-10-30",
        "2027-01-01",
      ),
    ).toBe(3);
    expect(
      count(
        { type: "relativeMonthly", index: "second", daysOfWeek: ["tuesday"] },
        "2026-10-13",
        "2026-11-10",
      ),
    ).toBe(1);
    expect(
      count(
        { type: "absoluteYearly", dayOfMonth: 24, month: 12 },
        "2024-12-24",
        "2026-12-24",
      ),
    ).toBe(2);
    expect(
      count(
        {
          type: "relativeYearly",
          index: "last",
          daysOfWeek: ["sunday"],
          month: 10,
        },
        "2024-10-27",
        "2026-12-01",
      ),
    ).toBe(3);
  });

  it("moves a series by days: every weekday, dates, and the week's start", () => {
    expect(
      retimeGraph(
        series(
          {
            type: "weekly",
            interval: 2,
            daysOfWeek: ["monday", "sunday"],
            firstDayOfWeek: "monday",
          },
          "2026-10-19",
        ),
        "2026-10-19",
        "2026-10-20",
      ),
    ).toEqual(
      series(
        {
          type: "weekly",
          interval: 2,
          daysOfWeek: ["tuesday", "monday"],
          firstDayOfWeek: "tuesday",
        },
        "2026-10-20",
      ),
    );
    expect(
      retimeGraph(
        series(
          { type: "absoluteYearly", dayOfMonth: 31, month: 12 },
          "2026-12-31",
        ),
        "2026-12-31",
        "2027-01-01",
      ),
    ).toEqual(
      series({ type: "absoluteYearly", dayOfMonth: 1, month: 1 }, "2027-01-01"),
    );
    const second = series(
      { type: "relativeMonthly", index: "second", daysOfWeek: ["tuesday"] },
      "2026-10-13",
    );
    expect(retimeGraph(second, "2026-10-13", "2026-10-14")).toBeUndefined();
    // Another time on the same day is fine.
    expect(retimeGraph(second, "2026-10-13", "2026-10-13")).toEqual(second);
  });
});
