// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addDays,
  firstDayOfWeek,
  isoWeek,
  parseDay,
  startOfWeek,
  stepView,
  viewDays,
  dayKey,
} from "./dates";
import { layoutBars, layoutDay } from "./layout";

const day = parseDay("2026-10-20"); // a Tuesday
const at = (hhmm: string, base = day) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const time = new Date(base);
  time.setHours(h, m);
  return time.getTime();
};
const span = ([start, end]: readonly [string, string]) => ({
  start: at(start),
  end: at(end),
});

describe("layoutDay", () => {
  it("puts overlapping events side by side, others full width", () => {
    const events = [
      ["09:00", "10:00"],
      ["09:30", "11:00"],
      ["10:00", "10:30"],
      ["13:00", "14:00"],
    ] as const;
    const placed = layoutDay(day, events, span);
    const byStart = (start: string) => placed.find((p) => p.item[0] === start);
    expect(byStart("09:00")).toMatchObject({ lane: 0, lanes: 2 });
    expect(byStart("09:30")).toMatchObject({ lane: 1, lanes: 2 });
    // 10:00 starts when the first lane is free again.
    expect(byStart("10:00")).toMatchObject({ lane: 0, lanes: 2 });
    expect(byStart("13:00")).toMatchObject({ lane: 0, lanes: 1 });
    expect(byStart("09:00")?.top).toBeCloseTo(9 / 24);
    expect(byStart("09:00")?.height).toBeCloseTo(1 / 24);
  });

  it("clips events that run over midnight", () => {
    const [placed] = layoutDay(
      day,
      [{ start: at("22:00"), end: at("02:00", addDays(day, 1)) }],
      (item) => item,
    );
    expect(placed?.top).toBeCloseTo(22 / 24);
    expect(placed?.height).toBeCloseTo(2 / 24);
  });

  it("puts short events that follow each other closely side by side", () => {
    const placed = layoutDay(
      day,
      [
        { start: at("09:00"), end: at("09:05") },
        { start: at("09:05"), end: at("09:10") },
        { start: at("09:15"), end: at("09:20") },
      ],
      (item) => item,
    );
    expect(placed.map(({ lane, lanes }) => [lane, lanes])).toEqual([
      [0, 2],
      [1, 2],
      [0, 2],
    ]);
  });
});

describe("layoutDay on days when the clocks change", () => {
  beforeAll(() => {
    vi.stubEnv("TZ", "Europe/Vienna");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  const place = (date: string, from: string, to: string) => {
    const [placed] = layoutDay(
      parseDay(date),
      [{ start: Date.parse(from), end: Date.parse(to) }],
      (item) => item,
    );
    return [(placed?.top ?? 0) * 24, (placed?.height ?? 0) * 24].map(
      (hours) => Math.round(hours * 100) / 100,
    );
  };

  it("puts events where the hour lines are", () => {
    // 23 hours long: 2:00 is skipped.
    expect(
      place("2026-03-29", "2026-03-29T10:00+02:00", "2026-03-29T11:00+02:00"),
    ).toEqual([10, 1]);
    expect(
      place("2026-03-29", "2026-03-29T22:00+02:00", "2026-03-30T00:00+02:00"),
    ).toEqual([22, 2]);
    // 25 hours long: 2:00 comes twice.
    expect(
      place("2026-10-25", "2026-10-25T10:00+01:00", "2026-10-25T11:00+01:00"),
    ).toEqual([10, 1]);
    // From the first 2:30 to the second one: still to be seen.
    expect(
      place("2026-10-25", "2026-10-25T02:30+02:00", "2026-10-25T02:30+01:00"),
    ).toEqual([2.5, 0.25]);
  });
});

describe("layoutBars", () => {
  it("stacks multi-day bars in rows and marks continuations", () => {
    const first = parseDay("2026-10-19");
    const bars = layoutBars(
      first,
      7,
      [
        {
          name: "conference",
          start: parseDay("2026-10-21").getTime(),
          end: parseDay("2026-10-24").getTime(),
        },
        {
          name: "holiday",
          start: parseDay("2026-10-22").getTime(),
          end: parseDay("2026-10-23").getTime(),
        },
        {
          name: "trip",
          start: parseDay("2026-10-15").getTime(),
          end: parseDay("2026-10-20").getTime(),
        },
        {
          name: "long",
          start: parseDay("2026-10-25").getTime(),
          end: parseDay("2026-10-30").getTime(),
        },
      ],
      (item) => item,
    );
    const of = (name: string) => bars.find((bar) => bar.item.name === name);
    expect(of("conference")).toMatchObject({ first: 2, last: 4, row: 0 });
    expect(of("holiday")).toMatchObject({ first: 3, last: 3, row: 1 });
    expect(of("trip")).toMatchObject({
      first: 0,
      last: 0,
      continuesBefore: true,
    });
    expect(of("long")).toMatchObject({
      first: 6,
      last: 6,
      continuesAfter: true,
    });
  });
});

describe("dates", () => {
  it("knows where weeks start", () => {
    expect(firstDayOfWeek("de-AT")).toBe(1);
    expect(firstDayOfWeek("en-US")).toBe(7);
    expect(dayKey(startOfWeek(day, 1))).toBe("2026-10-19");
    expect(dayKey(startOfWeek(day, 7))).toBe("2026-10-18");
  });

  it("computes the days of each view", () => {
    const week = viewDays("week", day, 1);
    expect([dayKey(week.first), dayKey(week.end)]).toEqual([
      "2026-10-19",
      "2026-10-26",
    ]);
    const month = viewDays("month", day, 1);
    expect([dayKey(month.first), dayKey(month.end)]).toEqual([
      "2026-09-28",
      "2026-11-09",
    ]);
    expect(dayKey(viewDays("agenda", day, 1).end)).toBe("2026-11-19");
  });

  it("steps views and keeps the day of month", () => {
    expect(dayKey(stepView("month", parseDay("2026-01-31"), 1))).toBe(
      "2026-02-28",
    );
    expect(dayKey(stepView("week", day, -1))).toBe("2026-10-13");
    expect(isoWeek(day)).toBe(43);
  });
});
