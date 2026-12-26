// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isNewer, newerRelease, openTarget } from "./android";

describe("openTarget", () => {
  it("reads a notification's link", () => {
    expect(
      openTarget("action0://open?account=gmail%3Ame%40example.com&message=m1"),
    ).toEqual({
      kind: "message",
      accountId: "gmail:me@example.com",
      messageId: "m1",
    });
    expect(openTarget("action0://open?account=microsoft%3Amax")).toEqual({
      kind: "inbox",
      accountId: "microsoft:max",
    });
  });

  it("reads the widgets' links", () => {
    expect(openTarget("action0://open?account=a&message=m%2F1&all=1")).toEqual({
      kind: "message",
      accountId: "a",
      messageId: "m/1",
      all: true,
    });
    expect(openTarget("action0://inbox")).toEqual({ kind: "inbox" });
    expect(openTarget("action0://inbox?account=a")).toEqual({
      kind: "inbox",
      accountId: "a",
    });
    expect(
      openTarget("action0://event?source=a&event=c%2Fe1&date=2026-12-24"),
    ).toEqual({
      kind: "event",
      source: "a",
      eventId: "c/e1",
      date: "2026-12-24",
    });
    expect(openTarget("action0://day?date=2026-12-24")).toEqual({
      kind: "day",
      date: "2026-12-24",
    });
    expect(openTarget("action0://compose?account=a")).toEqual({
      kind: "compose",
      accountId: "a",
    });
    expect(openTarget("action0://new-event")).toEqual({ kind: "newEvent" });
  });

  it("refuses anything else", () => {
    expect(openTarget("https://example.org/?account=x")).toBeNull();
    expect(openTarget("action0://open")).toBeNull();
    expect(openTarget("not a link")).toBeNull();
    expect(openTarget("action0://settings")).toBeNull();
    expect(openTarget("action0://day?date=../..")).toBeNull();
    expect(openTarget("action0://event?source=a&date=2026-12-24")).toBeNull();
  });
});

describe("isNewer", () => {
  it("compares versions part by part", () => {
    expect(isNewer("0.2.0", "0.1.9")).toBe(true);
    expect(isNewer("v1.10.0", "1.9.3")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.1.0", "0.2.0")).toBe(false);
  });
});

describe("newerRelease", () => {
  const answering = (status: number, body: unknown = {}) =>
    (() =>
      Promise.resolve(
        new Response(JSON.stringify(body), { status }),
      )) as typeof fetch;

  it("finds a newer release, or none", async () => {
    const release = { tag_name: "v0.2.0", html_url: "https://example.org/r" };
    expect(await newerRelease(answering(200, release), "0.1.0")).toEqual({
      version: "0.2.0",
      url: "https://example.org/r",
    });
    expect(await newerRelease(answering(200, release), "0.2.0")).toBeNull();
    // Nothing released yet.
    expect(await newerRelease(answering(404), "0.1.0")).toBeNull();
  });

  it("doesn't pass a failed check for being up to date", async () => {
    await expect(newerRelease(answering(403), "0.1.0")).rejects.toThrow(
      "HTTP 403",
    );
    await expect(
      newerRelease(() => Promise.reject(new TypeError("offline")), "0.1.0"),
    ).rejects.toThrow("offline");
  });
});
