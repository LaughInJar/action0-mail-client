import { describe, expect, it } from "vitest";
import { instantAt, isKnownZone, wallTime } from "./timeZones";

describe("time zones", () => {
  it("reads an instant on another zone's clock", () => {
    const instant = Date.parse("2026-10-22T08:30:00Z");
    expect(wallTime(instant, "Europe/Vienna")).toEqual({
      date: "2026-10-22",
      time: "10:30:00",
    });
    expect(wallTime(instant, "America/New_York")).toEqual({
      date: "2026-10-22",
      time: "04:30:00",
    });
  });

  it("finds the instant of a clock time, across daylight saving changes", () => {
    expect(
      new Date(instantAt("2026-10-22", "10:00", "Europe/Vienna")).toISOString(),
    ).toBe("2026-10-22T08:00:00.000Z");
    // After the change back to winter time.
    expect(
      new Date(instantAt("2026-10-26", "10:00", "Europe/Vienna")).toISOString(),
    ).toBe("2026-10-26T09:00:00.000Z");
    // 02:30 doesn't exist on 29 March 2026 in Vienna: the later side.
    expect(
      new Date(instantAt("2026-03-29", "02:30", "Europe/Vienna")).toISOString(),
    ).toBe("2026-03-29T01:30:00.000Z");
  });

  it("finds them west of UTC too, right around the changes", () => {
    const newYork = (date: string, time: string) =>
      new Date(instantAt(date, time, "America/New_York")).toISOString();
    // Summer time starts on 8 March 2026 at 02:00.
    expect(newYork("2026-03-08", "01:30")).toBe("2026-03-08T06:30:00.000Z");
    expect(newYork("2026-03-08", "03:30")).toBe("2026-03-08T07:30:00.000Z");
    expect(newYork("2026-03-08", "05:00")).toBe("2026-03-08T09:00:00.000Z");
    // Skipped: the later side.
    expect(newYork("2026-03-08", "02:30")).toBe("2026-03-08T07:30:00.000Z");
    // It ends on 1 November: 01:30 comes twice, the first counts.
    expect(newYork("2026-11-01", "01:30")).toBe("2026-11-01T05:30:00.000Z");
    expect(newYork("2026-11-01", "02:30")).toBe("2026-11-01T07:30:00.000Z");
    expect(
      new Date(instantAt("2026-10-25", "02:30", "Europe/Vienna")).toISOString(),
    ).toBe("2026-10-25T00:30:00.000Z");
  });

  it("reads back every hour of the days clocks change", () => {
    for (const [zone, days] of [
      ["Europe/Vienna", ["2026-03-29", "2026-10-25"]],
      ["America/New_York", ["2026-03-08", "2026-11-01"]],
      ["Australia/Sydney", ["2026-04-05", "2026-10-04"]],
      ["America/Sao_Paulo", ["2026-03-08"]],
    ] as const)
      for (const day of days)
        for (let hour = 4; hour < 24; hour++) {
          const time = `${String(hour).padStart(2, "0")}:15:00`;
          expect(wallTime(instantAt(day, time, zone), zone)).toEqual({
            date: day,
            time,
          });
        }
  });

  it("knows which zones Intl knows", () => {
    expect(isKnownZone("Europe/Vienna")).toBe(true);
    expect(isKnownZone("W. Europe Standard Time")).toBe(false);
  });
});
