/**
 * Trying again on its own: for what action0 does in the background (sending
 * scheduled mail, bringing snoozed mail back), where nobody may be there to
 * press a button.
 */
import { isMailError, type MailErrorReason } from "./errors";

const MINUTE = 60_000;
/** The waits after the first, second, … failure; the last one repeats. */
const WAITS_MS = [1, 2, 4, 8].map((minutes) => minutes * MINUTE);

/** Remembers what was tried, and when it's due again. Times are epoch ms. */
export class Retries {
  readonly #tried = new Map<string, { failures: number; again: number }>();

  /** Whether `key` may be tried now: not yet tried, or failed long enough ago. */
  due(key: string, now: number): boolean {
    const tried = this.#tried.get(key);
    return tried === undefined || now >= tried.again;
  }

  /** `key` is being tried (or done): not again, unless {@link failed} or {@link skipped} follows. */
  started(key: string): void {
    const failures = this.#tried.get(key)?.failures ?? 0;
    this.#tried.set(key, { failures, again: Number.POSITIVE_INFINITY });
  }

  /** It failed: again later, each time a bit later. Returns whether it's the first failure. */
  failed(key: string, now: number): boolean {
    const failures = (this.#tried.get(key)?.failures ?? 0) + 1;
    const wait = WAITS_MS[Math.min(failures, WAITS_MS.length) - 1] ?? MINUTE;
    this.#tried.set(key, { failures, again: now + wait });
    return failures === 1;
  }

  /** It couldn't be done just now (no failure): again in a minute. */
  skipped(key: string, now: number): void {
    const failures = this.#tried.get(key)?.failures ?? 0;
    this.#tried.set(key, { failures, again: now + MINUTE });
  }
}

/** Reasons that stay the same however often it's tried. */
const FINAL: ReadonlySet<MailErrorReason> = new Set<MailErrorReason>([
  "draftGone",
  "mailRejected",
  "mailTooBig",
  "sendAsDenied",
  // Trying again could send it twice.
  "sendUnconfirmed",
]);

/**
 * Whether trying again may help: no connection, a sign-in that ran out, a
 * busy server. Not once a server refused.
 */
export function worthRetrying(error: unknown): boolean {
  if (!isMailError(error)) return true;
  if (error.reason !== undefined && FINAL.has(error.reason)) return false;
  return !(
    error.code === "provider" &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500
  );
}
