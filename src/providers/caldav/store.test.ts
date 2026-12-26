import { describe, expect, it } from "vitest";
import { DAV_HOME, fakeDavServer, icsEvent } from "../../test/davServer";
import { DavStore } from "./store";

const KEY = "imap:me@example.com";
const URL_PERSONAL = `${DAV_HOME}personal/`;

const lunch = (uid: string) =>
  icsEvent({
    uid,
    start: "20261014T100000Z",
    end: "20261014T110000Z",
    summary: uid,
  });

/** A store of the fake server's calendar, checked on every sync. */
function setup(files: readonly string[], syncable = true) {
  const server = fakeDavServer({
    connected: [KEY],
    syncable,
    objects: {
      personal: Object.fromEntries(
        files.map((name) => [`${name}.ics`, lunch(name)]),
      ),
    },
  });
  const store = new DavStore(URL_PERSONAL, syncable, (request, signal) =>
    server.bridge.request(KEY, request, signal),
  );
  return {
    server,
    store,
    sync: () => store.sync(undefined, true),
    names: () =>
      [...store.objects()]
        .map(({ url }) => url.slice(URL_PERSONAL.length))
        .sort(),
    /** Requests since the last call: "GET a.ics", "REPORT multiget", … */
    asked: () =>
      server.requests
        .splice(0)
        .map(({ method, url, body }) =>
          method === "REPORT"
            ? `REPORT ${body?.includes("multiget") ? "multiget" : "changes"}`
            : `${method} ${url.slice(URL_PERSONAL.length)}`.trim(),
        ),
  };
}

describe("DavStore", () => {
  it("asks for the same changes again after fetching them failed", async () => {
    const { server, store, sync, names } = setup(["a"]);
    await sync();
    server.edit("personal", "b.ics", lunch("b"));
    server.intercept((request) =>
      request.body?.includes("multiget")
        ? { status: 503, headers: {}, body: "" }
        : undefined,
    );
    await expect(sync()).rejects.toMatchObject({ status: 503 });
    server.intercept(undefined);
    await sync();
    expect(names()).toEqual(["a.ics", "b.ics"]);
    expect(store.get(`${URL_PERSONAL}b.ics`)?.text).toContain("UID:b");
  });

  it("keeps everything while the server is busy, and goes on from there", async () => {
    const { server, sync, names, asked } = setup(["a", "b"]);
    await sync();
    for (const status of [429, 503]) {
      server.intercept(() => ({ status, headers: {}, body: "" }));
      await expect(sync()).rejects.toMatchObject({ status });
      expect(names()).toEqual(["a.ics", "b.ics"]);
    }
    server.intercept(undefined);
    server.edit("personal", "c.ics", lunch("c"));
    asked();
    await sync();
    // Only what's new: the token still counts.
    expect(asked()).toEqual(["REPORT changes", "REPORT multiget"]);
    expect(names()).toEqual(["a.ics", "b.ics", "c.ics"]);
  });

  it("lists everything again when the token ran out, fetching only what changed", async () => {
    const { server, sync, names, asked } = setup(["a", "b"]);
    await sync();
    server.edit("personal", "a.ics", lunch("a2"));
    server.remove("personal", "b.ics");
    let refused = false;
    server.intercept((request) => {
      if (refused || !request.body?.includes("sync-collection"))
        return undefined;
      refused = true;
      return { status: 403, headers: {}, body: "<valid-sync-token/>" };
    });
    asked();
    await sync();
    expect(asked()).toEqual([
      "REPORT changes",
      "REPORT changes",
      "REPORT multiget",
    ]);
    expect(names()).toEqual(["a.ics"]);
  });

  it("doesn't take an answer that's cut off for an empty calendar", async () => {
    for (const syncable of [true, false]) {
      const { server, sync, names } = setup(["a", "b"], syncable);
      await sync();
      server.intercept((_request, usual) => {
        const answer = usual();
        return { ...answer, body: answer.body.slice(0, -20) };
      });
      await expect(sync()).rejects.toMatchObject({
        reason: "calendarUnreadable",
      });
      expect(names()).toEqual(["a.ics", "b.ics"]);
    }
  });

  it("fetches objects one by one when one of them spoils the answer", async () => {
    const { server, store, sync, names, asked } = setup(["a", "b"]);
    server.intercept((request, usual) => {
      if (!request.body?.includes("multiget")) return undefined;
      const answer = usual();
      // A control character XML doesn't allow.
      return { ...answer, body: answer.body.replace("UID:b", "UID:\u0001b") };
    });
    await sync();
    expect(names()).toEqual(["a.ics", "b.ics"]);
    expect(store.get(`${URL_PERSONAL}a.ics`)?.text).toContain("UID:a");
    expect(asked()).toEqual([
      "REPORT changes",
      "REPORT multiget",
      "GET a.ics",
      "GET b.ics",
    ]);
  });

  it("reads the rest of a change list the server cut short", async () => {
    const { server, sync, names } = setup(["a", "b", "old"]);
    await sync();
    // Everything anew, in two parts; "old" is in neither.
    const head =
      '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">';
    const entry = (name: string) =>
      `<d:response><d:href>/calendars/me/personal/${name}.ics</d:href><d:propstat><d:prop><d:getetag>"new-${name}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    const part = (rest: string) => ({
      status: 207,
      headers: {},
      body: `${head}${rest}</d:multistatus>`,
    });
    server.intercept((request) => {
      const token = /<d:sync-token>([^<]*)</.exec(request.body ?? "")?.[1];
      if (token === undefined) return undefined;
      if (token === "")
        return part(
          `${entry("a")}<d:response><d:href>/calendars/me/personal/</d:href><d:status>HTTP/1.1 507 Insufficient Storage</d:status></d:response><d:sync-token>part-1</d:sync-token>`,
        );
      if (token === "part-1")
        return part(`${entry("b")}<d:sync-token>part-2</d:sync-token>`);
      return { status: 403, headers: {}, body: "" };
    });
    await sync();
    expect(names()).toEqual(["a.ics", "b.ics"]);
  });
});
