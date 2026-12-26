import type { Repeat } from "../../core/calendar";
import {
  dayAfter,
  daysBetween,
  previousDay,
  weekdayOf,
} from "../../core/recurrence";

/** Graph's `patternedRecurrence` (the parts action0 reads and writes). */
export interface GraphRecurrence {
  readonly pattern?: {
    readonly type?: string;
    readonly interval?: number;
    readonly daysOfWeek?: readonly string[];
    readonly dayOfMonth?: number;
    readonly month?: number;
    readonly index?: string;
    readonly firstDayOfWeek?: string;
  };
  readonly range?: {
    readonly type?: string;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly numberOfOccurrences?: number;
    readonly recurrenceTimeZone?: string;
  };
}

const DAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;
const WORKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday"];

/** Weekday name and day/month numbers of a "YYYY-MM-DD" day. */
function partsOf(day: string) {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  const weekday = DAY_NAMES[weekdayOf(day)] ?? "monday";
  return { weekday, year, month, date };
}

/** The day name `days` after one ("monday" → "tuesday"). */
function dayNameAfter(name: string, days: number): string {
  const at = DAY_NAMES.indexOf(
    name.toLowerCase() as (typeof DAY_NAMES)[number],
  );
  return DAY_NAMES[(((at + days) % 7) + 7) % 7] ?? name;
}

/** The {@link Repeat} of a Graph recurrence (`custom` for what action0 doesn't create). */
export function repeatOfGraph(
  recurrence: GraphRecurrence | null | undefined,
  startDay: string,
): Repeat | null {
  const pattern = recurrence?.pattern;
  if (!pattern) return null;
  const range = recurrence.range;
  if ((pattern.interval ?? 1) !== 1 || range?.type === "numbered")
    return { kind: "custom" };
  const ends =
    range?.type === "endDate" && range.endDate ? { until: range.endDate } : {};
  const own = partsOf(range?.startDate ?? startDay);
  const days = [...(pattern.daysOfWeek ?? [])].map((d) => d.toLowerCase());
  switch (pattern.type ?? "") {
    case "daily":
      return { kind: "daily", ...ends };
    case "weekly":
      if (days.length === 5 && WORKDAYS.every((d) => days.includes(d)))
        return { kind: "weekdays", ...ends };
      return days.length === 1 && days[0] === own.weekday
        ? { kind: "weekly", ...ends }
        : { kind: "custom" };
    case "absoluteMonthly":
      return pattern.dayOfMonth === own.date
        ? { kind: "monthly", ...ends }
        : { kind: "custom" };
    case "absoluteYearly":
      return pattern.dayOfMonth === own.date && pattern.month === own.month
        ? { kind: "yearly", ...ends }
        : { kind: "custom" };
    default:
      return { kind: "custom" };
  }
}

/** A Graph recurrence of one of the kinds action0 creates, from `startDay` on. */
export function graphRecurrence(
  repeat: Exclude<Repeat, { kind: "custom" }>,
  startDay: string,
  zone: string,
): GraphRecurrence {
  const own = partsOf(startDay);
  const pattern = (() => {
    switch (repeat.kind) {
      case "daily":
        return { type: "daily", interval: 1 };
      case "weekdays":
        return { type: "weekly", interval: 1, daysOfWeek: WORKDAYS };
      case "weekly":
        return { type: "weekly", interval: 1, daysOfWeek: [own.weekday] };
      case "monthly":
        return { type: "absoluteMonthly", interval: 1, dayOfMonth: own.date };
      case "yearly":
        return {
          type: "absoluteYearly",
          interval: 1,
          dayOfMonth: own.date,
          month: own.month,
        };
    }
  })();
  return {
    pattern,
    range: {
      type: repeat.until === undefined ? "noEnd" : "endDate",
      startDate: startDay,
      ...(repeat.until === undefined ? {} : { endDate: repeat.until }),
      recurrenceTimeZone: zone,
    },
  };
}

/**
 * A series' recurrence after its first day moved from `fromDay` to `toDay`:
 * the range starts there, all days of a weekly pattern move as much, and a
 * monthly or yearly date that named the old day names the new one.
 * Undefined if no pattern does that ("the second Tuesday").
 */
export function retimeGraph(
  recurrence: GraphRecurrence,
  fromDay: string,
  toDay: string,
): GraphRecurrence | undefined {
  const pattern = recurrence.pattern ?? {};
  const range = { ...recurrence.range, startDate: toDay };
  const by = daysBetween(fromDay, toDay);
  if (by === 0) return { ...recurrence, range };
  const from = partsOf(fromDay);
  const to = partsOf(toDay);
  switch (pattern.type) {
    case "relativeMonthly":
    case "relativeYearly":
      return undefined;
    case "weekly": {
      const days = pattern.daysOfWeek ?? [];
      return {
        pattern: {
          ...pattern,
          daysOfWeek: days.map((name) => dayNameAfter(name, by)),
          // "Every two weeks" counts weeks: they start later as well.
          ...(days.length > 1 && (pattern.interval ?? 1) !== 1
            ? {
                firstDayOfWeek: dayNameAfter(
                  pattern.firstDayOfWeek ?? "sunday",
                  by,
                ),
              }
            : {}),
        },
        range,
      };
    }
    case "absoluteMonthly":
    case "absoluteYearly":
      if (pattern.dayOfMonth !== from.date) return undefined;
      return {
        pattern: {
          ...pattern,
          dayOfMonth: to.date,
          ...(pattern.type === "absoluteYearly" ? { month: to.month } : {}),
        },
        range,
      };
    case "daily":
    case undefined:
    default:
      return { ...recurrence, range };
  }
}

const INDEXES = ["first", "second", "third", "fourth"];

/**
 * How many occurrences a series plans before `day`, deleted ones included
 * (a numbered range counts them too, but Graph doesn't list them).
 */
export function plannedBefore(
  recurrence: GraphRecurrence,
  day: string,
): number {
  const pattern = recurrence.pattern ?? {};
  const start = recurrence.range?.startDate ?? day;
  const interval = Math.max(1, pattern.interval ?? 1);
  const first = partsOf(start);
  const names = (pattern.daysOfWeek ?? []).map((name) => name.toLowerCase());
  // The first day of the week the series starts in.
  const weekStart = DAY_NAMES.indexOf(
    (
      pattern.firstDayOfWeek ?? "sunday"
    ).toLowerCase() as (typeof DAY_NAMES)[number],
  );
  const week = dayAfter(start, -((weekdayOf(start) - weekStart + 7) % 7));
  /** The date is `dayOfMonth`, or the last one of a shorter month. */
  const onDate = ({ year, month, date }: ReturnType<typeof partsOf>) => {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return date === Math.min(pattern.dayOfMonth ?? first.date, last);
  };
  /** The day is the n-th (or last) one of the named weekdays in its month. */
  const onIndex = (at: string) => {
    const { year, month, date } = partsOf(at);
    const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const named = Array.from({ length }, (_, i) =>
      dayAfter(at, i + 1 - date),
    ).filter((other) => names.includes(partsOf(other).weekday));
    const index = INDEXES.indexOf(pattern.index ?? "first");
    return at === (index === -1 ? named.at(-1) : named[index]);
  };
  const planned = (at: string): boolean => {
    const own = partsOf(at);
    const months = (own.year - first.year) * 12 + own.month - first.month;
    switch (pattern.type) {
      case "daily":
        return daysBetween(start, at) % interval === 0;
      case "weekly":
        return (
          names.includes(own.weekday) &&
          Math.floor(daysBetween(week, at) / 7) % interval === 0
        );
      case "absoluteMonthly":
        return months % interval === 0 && onDate(own);
      case "relativeMonthly":
        return months % interval === 0 && onIndex(at);
      case "absoluteYearly":
        return (
          own.month === pattern.month &&
          (own.year - first.year) % interval === 0 &&
          onDate(own)
        );
      case "relativeYearly":
        return (
          own.month === pattern.month &&
          (own.year - first.year) % interval === 0 &&
          onIndex(at)
        );
      case undefined:
      default:
        return false;
    }
  };
  let count = 0;
  const days = daysBetween(start, day);
  for (let i = 0; i < days; i++) if (planned(dayAfter(start, i))) count++;
  return count;
}

/**
 * Splits a series at the occurrence on `day`: the old one ends the day
 * before, the new one starts on it with what's left of a numbered range
 * (`before` occurrences took place already).
 */
export function splitGraph(
  recurrence: GraphRecurrence,
  day: string,
  before: number,
): { readonly old: GraphRecurrence; readonly rest: GraphRecurrence } {
  const range = recurrence.range ?? {};
  const { numberOfOccurrences: _count, ...dated } = range;
  return {
    old: {
      ...recurrence,
      range: { ...dated, type: "endDate", endDate: previousDay(day) },
    },
    rest: {
      ...recurrence,
      range: {
        ...range,
        startDate: day,
        ...(range.type === "numbered"
          ? {
              numberOfOccurrences: Math.max(
                1,
                (range.numberOfOccurrences ?? 1) - before,
              ),
            }
          : {}),
      },
    },
  };
}
