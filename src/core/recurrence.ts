/**
 * Repeating events as iCalendar rules (RFC 5545 `RRULE`, as Google keeps
 * them): the {@link Repeat} kinds action0 shows, and how a series is split
 * for "this and following".
 */
import { instantAt, isKnownZone, localZone, wallTime } from "./timeZones";
import { timeOf, type EventTime, type Repeat } from "./calendar";

/** RFC 5545 weekday codes, Sunday first (like `Date.getDay()`). */
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const WORKDAYS = "MO,TU,WE,TH,FR";
const DAY = 24 * 60 * 60 * 1000;

/** The day an event time falls on where it's planned: "YYYY-MM-DD". */
export function dayOf(time: EventTime): string {
  if ("date" in time) return time.date;
  return wallTime(Date.parse(time.dateTime), time.timeZone ?? localZone()).date;
}

/** A "YYYY-MM-DD" day as its midnight in UTC, to count days with. */
const utcOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Weekday (0 = Sunday) of a "YYYY-MM-DD" day. */
export function weekdayOf(day: string): number {
  return new Date(utcOf(day)).getUTCDay();
}

/** The day `days` after a "YYYY-MM-DD" day. */
export function dayAfter(day: string, days: number): string {
  return new Date(utcOf(day) + days * DAY).toISOString().slice(0, 10);
}

/** How many days `to` is after `from` ("YYYY-MM-DD"). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcOf(to) - utcOf(from)) / DAY);
}

/** The parts of an `RRULE:` line, upper-cased keys. */
function partsOf(line: string): Map<string, string> {
  const parts = new Map<string, string>();
  for (const part of line.replace(/^RRULE:/i, "").split(";")) {
    const [key, value] = part.split("=");
    if (key && value !== undefined) parts.set(key.toUpperCase(), value);
  }
  return parts;
}

function lineOf(parts: ReadonlyMap<string, string>): string {
  return `RRULE:${[...parts].map(([key, value]) => `${key}=${value}`).join(";")}`;
}

const isRule = (line: string) => /^RRULE:/i.test(line);

/** "20261231" or "20261231T225959Z" as the day it ends on ("YYYY-MM-DD"). */
function untilDay(value: string, zone: string): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(
    value,
  );
  if (!match) return undefined;
  const [, y, m, d, hh, mm, ss, z] = match;
  const day = `${y ?? ""}-${m ?? ""}-${d ?? ""}`;
  if (hh === undefined || z === undefined) return day;
  const instant = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss),
  );
  return wallTime(instant, zone).date;
}

/**
 * The {@link Repeat} of an event's recurrence lines (`RRULE`, `EXDATE`, …):
 * `null` without a rule, `custom` for anything action0 doesn't create.
 */
export function repeatOf(
  lines: readonly string[] | undefined,
  start: EventTime,
): Repeat | null {
  const rules = (lines ?? []).filter(isRule);
  const rule = rules[0];
  if (rule === undefined)
    return (lines ?? []).some((line) => /^RDATE/i.test(line))
      ? { kind: "custom" }
      : null;
  if (rules.length > 1) return { kind: "custom" };
  const parts = partsOf(rule);
  const known = new Set(["FREQ", "INTERVAL", "UNTIL", "BYDAY", "WKST"]);
  const day = dayOf(start);
  const [, month, date] = day.split("-").map(Number);
  // BYMONTHDAY/BYMONTH that only repeat the start are fine.
  if (parts.get("BYMONTHDAY") === String(date)) known.add("BYMONTHDAY");
  if (parts.get("BYMONTH") === String(month)) known.add("BYMONTH");
  if ([...parts.keys()].some((key) => !known.has(key)))
    return { kind: "custom" };
  if ((parts.get("INTERVAL") ?? "1") !== "1") return { kind: "custom" };
  const zone = "timeZone" in start ? (start.timeZone ?? localZone()) : "";
  const until = parts.has("UNTIL")
    ? untilDay(parts.get("UNTIL") ?? "", zone || localZone())
    : undefined;
  if (parts.has("UNTIL") && until === undefined) return { kind: "custom" };
  const byDay = parts.get("BYDAY");
  const ends = until === undefined ? {} : { until };
  const ownDay = WEEKDAYS[weekdayOf(day)];
  switch (parts.get("FREQ") ?? "") {
    case "DAILY":
      if (byDay === undefined) return { kind: "daily", ...ends };
      return byDay === WORKDAYS
        ? { kind: "weekdays", ...ends }
        : { kind: "custom" };
    case "WEEKLY":
      if (byDay === WORKDAYS) return { kind: "weekdays", ...ends };
      return byDay === undefined || byDay === ownDay
        ? { kind: "weekly", ...ends }
        : { kind: "custom" };
    case "MONTHLY":
      return byDay === undefined
        ? { kind: "monthly", ...ends }
        : { kind: "custom" };
    case "YEARLY":
      return byDay === undefined
        ? { kind: "yearly", ...ends }
        : { kind: "custom" };
    default:
      return { kind: "custom" };
  }
}

/** "YYYY-MM-DD" → "YYYYMMDD". */
const basicDay = (day: string) => day.replace(/-/g, "");

/** An instant as "YYYYMMDDTHHMMSSZ". */
function basicUtc(instant: number): string {
  return new Date(instant)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** `UNTIL` for the last day of a series starting at `start`. */
function untilValue(day: string, start: EventTime): string {
  if ("date" in start) return basicDay(day);
  return basicUtc(instantAt(day, "23:59:59", start.timeZone ?? localZone()));
}

/**
 * The `RRULE` line of one of the kinds action0 creates, for a series
 * starting at `start` (weekly repeats on its weekday).
 */
export function ruleOf(
  repeat: Exclude<Repeat, { kind: "custom" }>,
  start: EventTime,
): string {
  const parts = new Map<string, string>();
  switch (repeat.kind) {
    case "daily":
      parts.set("FREQ", "DAILY");
      break;
    case "weekdays":
      parts.set("FREQ", "WEEKLY");
      parts.set("BYDAY", WORKDAYS);
      break;
    case "weekly":
      parts.set("FREQ", "WEEKLY");
      parts.set("BYDAY", WEEKDAYS[weekdayOf(dayOf(start))] ?? "MO");
      break;
    case "monthly":
      parts.set("FREQ", "MONTHLY");
      break;
    case "yearly":
      parts.set("FREQ", "YEARLY");
      break;
  }
  if (repeat.until !== undefined)
    parts.set("UNTIL", untilValue(repeat.until, start));
  return lineOf(parts);
}

/** The weekday code `days` after one; undefined if it's not a plain weekday ("2TU"). */
function weekdayAfter(code: string, days: number): string | undefined {
  const at = WEEKDAYS.indexOf(code as (typeof WEEKDAYS)[number]);
  return at === -1 ? undefined : WEEKDAYS[(((at + days) % 7) + 7) % 7];
}

/**
 * A rule's parts after its series moved by whole days, so that every
 * occurrence moves by as many; undefined where no rule does that (the
 * second Tuesday, the last day of the month).
 */
function movedByDays(
  parts: ReadonlyMap<string, string>,
  oldDay: string,
  newDay: string,
): Map<string, string> | undefined {
  const days = daysBetween(oldDay, newDay);
  const moved = new Map(parts);
  if (days === 0) return moved;
  const [, oldMonth, oldDate] = oldDay.split("-").map(Number);
  const [, newMonth, newDate] = newDay.split("-").map(Number);
  const byDay = parts.get("BYDAY");
  const frequency = parts.get("FREQ") ?? "";
  if (frequency === "WEEKLY" || frequency === "DAILY") {
    if (byDay === undefined) return moved;
    const codes = byDay.split(",").map((code) => weekdayAfter(code, days));
    if (codes.includes(undefined)) return undefined;
    moved.set("BYDAY", codes.join(","));
    // "Every two weeks" counts weeks: they start as many days later too,
    // so days don't end up in another one.
    if (codes.length > 1 && (parts.get("INTERVAL") ?? "1") !== "1")
      moved.set("WKST", weekdayAfter(parts.get("WKST") ?? "MO", days) ?? "MO");
    return moved;
  }
  if (
    byDay !== undefined ||
    parts.has("BYSETPOS") ||
    parts.has("BYYEARDAY") ||
    parts.has("BYWEEKNO")
  )
    return undefined;
  const dates = parts.get("BYMONTHDAY");
  if (dates === String(oldDate)) moved.set("BYMONTHDAY", String(newDate));
  else if (dates !== undefined) {
    const next = dates.split(",").map((date) => Number(date) + days);
    // Only where every month has them, before and after.
    if (dates.includes("-") || next.some((date) => date < 1 || date > 28))
      return undefined;
    moved.set("BYMONTHDAY", next.join(","));
  }
  const months = parts.get("BYMONTH");
  if (months !== undefined && oldMonth !== newMonth) {
    if (months !== String(oldMonth)) return undefined;
    moved.set("BYMONTH", String(newMonth));
  }
  return moved;
}

/** `20261231` or `20261231T225959(Z)` as an event time (in `zone` without the Z). */
function basicTime(value: string, zone: string): EventTime | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(
    value,
  );
  if (!match) return undefined;
  const [, y = "", m = "", d = "", hh, mm = "", ss = "", utc] = match;
  const date = `${y}-${m}-${d}`;
  if (hh === undefined) return { date };
  return {
    dateTime: new Date(
      instantAt(date, `${hh}:${mm}:${ss}`, utc ? "UTC" : zone),
    ).toISOString(),
    timeZone: utc ? "UTC" : zone,
  };
}

/** `UNTIL` after a series moved: see {@link retimeRule}. */
function movedUntil(value: string, from: EventTime, to: EventTime): string {
  const zone = "timeZone" in from ? (from.timeZone ?? localZone()) : "UTC";
  const until = basicTime(value, zone);
  if (!until) return value;
  if ("date" in to) return basicDay(untilDay(value, zone) ?? dayOf(until));
  if ("date" in until) return untilValue(until.date, to);
  if ("date" in from) return value;
  // The very time of the last occurrence: it goes along, or that one would
  // be left out. A last day the user chose stays.
  const last = Date.parse(until.dateTime);
  const exact =
    wallTime(last, zone).time ===
    wallTime(Date.parse(from.dateTime), zone).time;
  if (!exact) return value;
  const moved = moveLike(
    { dateTime: until.dateTime, timeZone: zone },
    from,
    to,
  );
  return basicUtc(timeOf(moved));
}

/** A line with dates (`EXDATE`, `RDATE`) after its series moved. */
function movedDates(line: string, from: EventTime, to: EventTime): string {
  const colon = line.indexOf(":");
  if (colon === -1) return line;
  const head = line.slice(0, colon);
  const values = line.slice(colon + 1).split(",");
  const name = head.split(";")[0] ?? "";
  const own = /;TZID=([^;]+)/i.exec(head)?.[1]?.replace(/"/g, "");
  const zone = own && isKnownZone(own) ? own : undefined;
  if (own && !zone) return line;
  const times = values.map((value) => basicTime(value, zone ?? localZone()));
  const moved: string[] = [];
  let timed = false;
  for (const time of times) {
    // Periods and anything unknown stay as they are.
    if (!time) return line;
    // In the series' zone: that's where its clock counts.
    const next = moveLike(
      "dateTime" in time && "timeZone" in from && from.timeZone
        ? { ...time, timeZone: from.timeZone }
        : time,
      from,
      to,
    );
    if ("date" in next) moved.push(basicDay(next.date));
    else {
      timed = true;
      moved.push(basicUtc(Date.parse(next.dateTime)));
    }
  }
  return `${name}${timed ? "" : ";VALUE=DATE"}:${moved.join(",")}`;
}

/**
 * A series' recurrence lines after its start moved from `from` to `to`, so
 * that every occurrence moves as much: all weekdays of a weekly rule go
 * along (Mon/Wed/Fri becomes Tue/Thu/Sat), and a `BYMONTHDAY`/`BYMONTH`
 * that named the old date names the new one; left-out and extra dates move
 * too. Undefined if no rule does that ("every second Tuesday" of a month):
 * then only the time can change.
 */
export function retimeRule(
  lines: readonly string[],
  from: EventTime,
  to: EventTime,
): string[] | undefined {
  if (dayOf(from) === dayOf(to) && timeOf(from) === timeOf(to))
    return [...lines];
  const moved: string[] = [];
  for (const line of lines) {
    if (!isRule(line)) {
      moved.push(movedDates(line, from, to));
      continue;
    }
    const before = partsOf(line);
    // Rules that name their hours don't follow the start.
    if (["BYHOUR", "BYMINUTE", "BYSECOND"].some((key) => before.has(key)))
      return undefined;
    const parts = movedByDays(before, dayOf(from), dayOf(to));
    if (!parts) return undefined;
    const until = parts.get("UNTIL");
    if (until !== undefined) parts.set("UNTIL", movedUntil(until, from, to));
    moved.push(lineOf(parts));
  }
  return moved;
}

/**
 * Splits a series' recurrence lines at the occurrence that starts at `at`
 * (as originally planned): the old series ends just before it, and the new
 * one, starting there, has what's left of a `COUNT` (`before` occurrences
 * took place already).
 */
export function splitRule(
  lines: readonly string[],
  at: EventTime,
  before: number,
): { readonly old: string[]; readonly rest: string[] } {
  const end =
    "date" in at
      ? basicDay(previousDay(at.date))
      : basicUtc(Date.parse(at.dateTime) - 1000);
  const old = lines.map((line) => {
    if (!isRule(line)) return line;
    const parts = partsOf(line);
    parts.delete("COUNT");
    parts.set("UNTIL", end);
    return lineOf(parts);
  });
  const rest = lines.map((line) => {
    if (!isRule(line)) return line;
    const parts = partsOf(line);
    const count = parts.get("COUNT");
    if (count !== undefined)
      parts.set("COUNT", String(Math.max(1, Number(count) - before)));
    return lineOf(parts);
  });
  return { old, rest };
}

/**
 * "This and following" at a provider: the new series is created before the
 * old one is shortened, and taken back if that fails. So at worst events
 * are there twice, never gone.
 */
export async function splitSeries<T>(steps: {
  readonly create: () => Promise<T>;
  readonly shorten: () => Promise<void>;
  readonly remove: (created: T) => Promise<void>;
}): Promise<T> {
  const created = await steps.create();
  try {
    await steps.shorten();
  } catch (error) {
    await steps.remove(created).catch(() => undefined);
    throw error;
  }
  return created;
}

/** The day before a "YYYY-MM-DD" day. */
export function previousDay(day: string): string {
  return dayAfter(day, -1);
}

/** The rule's last day, if it ends by date ("YYYY-MM-DD"). */
export function ruleUntil(
  lines: readonly string[],
  start: EventTime,
): string | undefined {
  const rule = lines.find(isRule);
  const value = rule === undefined ? undefined : partsOf(rule).get("UNTIL");
  if (value === undefined) return undefined;
  const zone = "timeZone" in start ? (start.timeZone ?? localZone()) : "";
  return untilDay(value, zone || localZone());
}

/** Seconds since midnight on a clock ("HH:MM:SS"). */
function secondsOf(clock: string): number {
  const [hours = 0, minutes = 0, seconds = 0] = clock.split(":").map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Where a series' `start` (or `end`) goes when one of its occurrences
 * moved from `from` to `to`: as many days and as much on the clock, where
 * the series is planned, so a daylight saving change between the two makes
 * no difference. Switching between all-day and timed takes the
 * occurrence's new form.
 */
export function moveLike(
  series: EventTime,
  from: EventTime,
  to: EventTime,
): EventTime {
  if ("date" in to)
    return {
      date: dayAfter(dayOf(series), daysBetween(dayOf(from), dayOf(to))),
    };
  const zone =
    to.timeZone ??
    ("date" in series ? undefined : series.timeZone) ??
    ("date" in from ? undefined : from.timeZone) ??
    localZone();
  const next = wallTime(Date.parse(to.dateTime), zone);
  if ("date" in series)
    // Timed now: the occurrence's new clock time, as many days on.
    return {
      ...to,
      dateTime: new Date(
        instantAt(
          dayAfter(next.date, daysBetween(dayOf(from), series.date)),
          next.time,
          zone,
        ),
      ).toISOString(),
    };
  if ("date" in from) return series;
  if (timeOf(from) === timeOf(to)) return { ...series, timeZone: zone };
  const before = wallTime(Date.parse(from.dateTime), zone);
  const own = wallTime(Date.parse(series.dateTime), zone);
  const clock =
    secondsOf(own.time) + secondsOf(next.time) - secondsOf(before.time);
  const day = dayAfter(
    own.date,
    daysBetween(before.date, next.date) + Math.floor(clock / 86_400),
  );
  const rest = ((clock % 86_400) + 86_400) % 86_400;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    dateTime: new Date(
      instantAt(
        day,
        `${pad(Math.floor(rest / 3600))}:${pad(Math.floor(rest / 60) % 60)}:${pad(rest % 60)}`,
        zone,
      ),
    ).toISOString(),
    timeZone: zone,
  };
}
