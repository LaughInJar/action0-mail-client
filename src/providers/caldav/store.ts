import { MailError } from "../../core/errors";
import { waitFor } from "../../lib/shared";
import type { DavRequest, DavResponse } from "./bridge";
import {
  CALDAV,
  CARDDAV,
  DAV,
  ETAGS_PROPFIND,
  multiget,
  parseMultistatus,
  propHas,
  propText,
  sameUrl,
  syncCollection,
  urlKey,
  type DavResource,
} from "./dav";

/** Sends a request to the calendar server (errors already mapped). */
export type DavSend = (
  request: DavRequest,
  signal?: AbortSignal,
) => Promise<DavResponse>;

/**
 * One object of a collection: a calendar object (`.ics`: a single event or
 * a series with its changes) or a contact (`.vcf`).
 */
export interface StoredObject {
  readonly url: string;
  /** Unknown right after a write whose answer had none: the next sync fetches it. */
  readonly etag?: string;
  readonly text: string;
}

/** Objects fetched per `calendar-multiget`. */
const MULTIGET_BATCH = 50;

/** A calendar is checked at most this often unless a change forces it. */
const FRESH_MS = 15_000;

/** Pages of a change list read in one go at most (servers may cut them short). */
const MAX_PAGES = 100;

/** Statuses that pass: the server is busy, or something in front of it is. */
const PASSING = new Set([408, 425, 429, 502, 503, 504]);

const XML = { "Content-Type": "application/xml; charset=utf-8" };

/**
 * A calendar's or address book's objects, in memory only, brought up to
 * date with the server's change list (`sync-collection`, RFC 6578) or,
 * where it has none, by comparing ETags; only new and changed objects are
 * fetched. Objects only go when the server says they're gone: a sync that
 * fails halfway leaves the others, and the next one starts where the last
 * complete one ended.
 */
export class DavStore {
  readonly url: string;
  readonly #kind: "calendar" | "addressbook";
  readonly #send: DavSend;
  readonly #now: () => number;
  /** The server keeps a change list for this calendar. */
  #syncable: boolean;
  #token = "";
  /** By {@link urlKey}. */
  readonly #objects = new Map<string, StoredObject>();
  #checkedAt = Number.NEGATIVE_INFINITY;
  #running: Promise<void> | undefined;

  constructor(
    url: string,
    syncable: boolean,
    send: DavSend,
    now: () => number = Date.now,
    kind: "calendar" | "addressbook" = "calendar",
  ) {
    this.url = url;
    this.#kind = kind;
    this.#syncable = syncable;
    this.#send = send;
    this.#now = now;
  }

  /** The objects as last fetched. */
  objects(): IterableIterator<StoredObject> {
    return this.#objects.values();
  }

  get(url: string): StoredObject | undefined {
    return this.#objects.get(urlKey(url));
  }

  /** Records the object as written (its new ETag, if the server said). */
  put(object: StoredObject): void {
    this.#objects.set(urlKey(object.url), object);
  }

  forget(url: string): void {
    this.#objects.delete(urlKey(url));
  }

  /**
   * Brings the objects up to date: shared while running (`signal` only ends
   * this wait), skipped if recent unless `force`.
   */
  sync(signal?: AbortSignal, force = false): Promise<void> {
    if (this.#running) return waitFor(this.#running, signal);
    if (!force && this.#now() - this.#checkedAt < FRESH_MS)
      return Promise.resolve();
    const running = this.#sync().finally(() => {
      this.#running = undefined;
    });
    // Nobody may be waiting any more when it fails.
    running.catch(() => undefined);
    this.#running = running;
    return waitFor(running, signal);
  }

  async #sync(): Promise<void> {
    if (this.#syncable) await this.#followChanges();
    else await this.#compareEtags();
    this.#checkedAt = this.#now();
  }

  /**
   * Follows the change list since the last token: changed objects are
   * fetched, removed ones go. `restarted`: the token ran out, so
   * everything is listed again (what's unchanged isn't fetched again).
   */
  async #followChanges(restarted = false): Promise<void> {
    const complete = this.#token === "";
    const present = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await this.#send({
        method: "REPORT",
        url: this.url,
        headers: XML,
        body: syncCollection(this.#token),
      });
      if (answer.status !== 207) {
        if (PASSING.has(answer.status)) throw httpError(answer);
        if (this.#token !== "" && !restarted) {
          // The token ran out (RFC 6578, valid-sync-token): start over.
          this.#token = "";
          return this.#followChanges(true);
        }
        // No change list after all: ETags then.
        this.#token = "";
        this.#syncable = false;
        return this.#compareEtags();
      }
      const { resources, syncToken } = parseMultistatus(
        answer.body,
        answer.url,
      );
      // The server cut the list short (RFC 6578, 3.6): the rest comes next.
      const more = resources.some(
        (resource) =>
          resource.status === 507 && sameUrl(resource.url, this.url),
      );
      const listed = resources.filter(
        (resource) => !sameUrl(resource.url, this.url),
      );
      const gone = listed.filter((resource) => resource.status === 404);
      const there = listed.filter((resource) => resource.status !== 404);
      for (const { url } of there) present.add(urlKey(url));
      await this.#fetch(this.#newer(there));
      for (const { url } of gone) this.forget(url);
      // Only now: had fetching failed, the next sync has to list these again.
      if (syncToken) this.#token = syncToken;
      if (more && syncToken) continue;
      if (complete && !more) this.#keepOnly(present);
      return;
    }
  }

  /** Every object's ETag: gone ones are dropped, new and changed ones fetched. */
  async #compareEtags(): Promise<void> {
    const answer = await this.#send({
      method: "PROPFIND",
      url: this.url,
      headers: { ...XML, Depth: "1" },
      body: ETAGS_PROPFIND,
    });
    if (answer.status !== 207) throw httpError(answer);
    const there = parseMultistatus(answer.body, answer.url).resources.filter(
      (resource) =>
        !sameUrl(resource.url, this.url) &&
        !propHas(resource, DAV, "resourcetype", DAV, "collection"),
    );
    await this.#fetch(this.#newer(there));
    this.#keepOnly(new Set(there.map(({ url }) => urlKey(url))));
  }

  /** The URLs of resources that aren't known in this version. */
  #newer(resources: readonly DavResource[]): string[] {
    return resources
      .filter((resource) => {
        const etag = propText(resource, DAV, "getetag");
        return !etag || this.get(resource.url)?.etag !== etag;
      })
      .map((resource) => resource.url);
  }

  /** Drops the objects a complete list doesn't have. */
  #keepOnly(present: ReadonlySet<string>) {
    for (const key of [...this.#objects.keys()])
      if (!present.has(key)) this.#objects.delete(key);
  }

  /** Fetches objects by URL (`calendar-multiget`, in batches). */
  async #fetch(urls: readonly string[]): Promise<void> {
    for (let start = 0; start < urls.length; start += MULTIGET_BATCH)
      await this.#fetchBatch(urls.slice(start, start + MULTIGET_BATCH));
  }

  async #fetchBatch(urls: readonly string[]): Promise<void> {
    const answer = await this.#send({
      method: "REPORT",
      url: this.url,
      headers: { ...XML, Depth: "1" },
      body: multiget(
        urls.map((url) => new URL(url).pathname),
        this.#kind,
      ),
    });
    if (answer.status !== 207) throw httpError(answer);
    const missing = new Map(urls.map((url) => [urlKey(url), url]));
    let resources: readonly DavResource[] = [];
    try {
      resources = parseMultistatus(answer.body, answer.url).resources;
    } catch {
      // One object with characters XML doesn't allow spoils the whole
      // answer: each one on its own then.
    }
    for (const resource of resources) {
      missing.delete(urlKey(resource.url));
      if (resource.status === 404) {
        this.forget(resource.url);
        continue;
      }
      const text =
        this.#kind === "calendar"
          ? propText(resource, CALDAV, "calendar-data")
          : propText(resource, CARDDAV, "address-data");
      if (!text) continue;
      const etag = propText(resource, DAV, "getetag");
      this.put({ url: resource.url, text, ...(etag ? { etag } : {}) });
    }
    for (const url of missing.values()) await this.#fetchOne(url);
  }

  /** Fetches one object as it is, where `multiget` had no readable answer for it. */
  async #fetchOne(url: string): Promise<void> {
    const answer = await this.#send({ method: "GET", url, headers: {} });
    if (PASSING.has(answer.status)) throw httpError(answer);
    if (answer.status === 404 || answer.status === 410) this.forget(url);
    // One the server doesn't hand out doesn't keep the others back.
    if (answer.status < 200 || answer.status >= 300 || !answer.body) return;
    const etag = answer.headers.etag;
    this.put({ url, text: answer.body, ...(etag ? { etag } : {}) });
  }
}

function httpError({ status }: DavResponse): MailError {
  return new MailError(
    status === 429 ? "rate-limited" : "provider",
    `The calendar server answered ${String(status)}.`,
    { status },
  );
}
