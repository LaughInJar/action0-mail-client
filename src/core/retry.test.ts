import { describe, expect, it } from "vitest";
import { MailError } from "./errors";
import { Retries, worthRetrying } from "./retry";

const MINUTE = 60_000;

describe("Retries", () => {
  it("tries once, and again after a failure, waiting longer each time", () => {
    const retries = new Retries();
    let now = 0;
    expect(retries.due("a", now)).toBe(true);
    retries.started("a");
    expect(retries.due("a", now + 60 * MINUTE)).toBe(false);
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      expect(retries.failed("a", now)).toBe(i === 0);
      let wait = 0;
      while (!retries.due("a", now + wait)) wait += MINUTE;
      waits.push(wait / MINUTE);
      now += wait;
      retries.started("a");
    }
    expect(waits).toEqual([1, 2, 4, 8, 8, 8]);
    // Another mail (or the same at another time) is independent.
    expect(retries.due("b", now)).toBe(true);
  });

  it("asks again in a minute for what couldn't be done just now", () => {
    const retries = new Retries();
    retries.started("a");
    retries.skipped("a", 0);
    expect(retries.due("a", MINUTE - 1)).toBe(false);
    expect(retries.due("a", MINUTE)).toBe(true);
    // It wasn't a failure.
    expect(retries.failed("a", MINUTE)).toBe(true);
  });
});

describe("worthRetrying", () => {
  it("tells trouble that passes from a refusal", () => {
    expect(worthRetrying(new MailError("network", "Offline"))).toBe(true);
    expect(worthRetrying(new MailError("auth-required", "Sign in"))).toBe(true);
    expect(
      worthRetrying(new MailError("provider", "Busy", { status: 503 })),
    ).toBe(true);
    expect(worthRetrying(new MailError("provider", "Try later"))).toBe(true);
    expect(worthRetrying(new Error("?"))).toBe(true);
    expect(
      worthRetrying(new MailError("provider", "Bad", { status: 400 })),
    ).toBe(false);
    expect(
      worthRetrying(
        new MailError("provider", "No such user", { reason: "mailRejected" }),
      ),
    ).toBe(false);
    // It may be out already.
    expect(
      worthRetrying(
        new MailError("network", "Lost", { reason: "sendUnconfirmed" }),
      ),
    ).toBe(false);
  });
});
