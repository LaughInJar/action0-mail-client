import type { AuthSession } from "./types";

/** Options of {@link installRefreshOnInteraction}. */
export interface RefreshOnInteractionOptions {
  /** Refresh tokens that expire within this many milliseconds. */
  readonly windowMs?: number;
  /** Minimum time between two attempts for the same session. */
  readonly cooldownMs?: number;
  readonly target?: EventTarget;
  readonly now?: () => number;
}

/** Default lead time before expiry in which a token counts as "expiring soon". */
export const REFRESH_WINDOW_MS = 5 * 60_000;

/** True if the session is signed in but its token expires within `windowMs`. */
export function isExpiringSoon(
  session: AuthSession,
  now: number,
  windowMs = REFRESH_WINDOW_MS,
): boolean {
  return (
    session.status === "signed-in" &&
    session.expiresAt !== undefined &&
    session.expiresAt - now < windowMs
  );
}

/** Keys that don't count as a gesture for browsers, or only as half of one. */
const NO_GESTURE = new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Control",
  "Escape",
  "Fn",
  "Meta",
  "NumLock",
  "Shift",
]);

/**
 * Whether a popup may open on this event: a press of a mouse button or of a
 * real key. (Browsers count a finger only once it's lifted, and by then it
 * may have scrolled; touch gets the reconnect bar.)
 */
function mayOpenPopup(event: Event): boolean {
  if ("key" in event && NO_GESTURE.has(event.key as string)) return false;
  if (
    "pointerType" in event &&
    (event.pointerType === "touch" || event.pointerType === "pen")
  )
    return false;
  // Not known everywhere; where it is, it's the browser's own answer.
  return (
    (navigator.userActivation as UserActivation | undefined)?.isActive !== false
  );
}

/**
 * Refreshes tokens that are about to expire on the user's next click or key
 * press, because only a user gesture may open the sign-in popup. With an
 * active Google session the popup closes by itself.
 *
 * At most one session is refreshed per gesture (browsers allow one popup per
 * activation). Already expired sessions are left alone: the UI shows a
 * reconnect bar for them instead of popping up unexpectedly.
 *
 * @returns A function that removes the listeners.
 */
export function installRefreshOnInteraction(
  getSessions: () => readonly AuthSession[],
  options: RefreshOnInteractionOptions = {},
): () => void {
  const {
    windowMs = REFRESH_WINDOW_MS,
    cooldownMs = 60_000,
    target = window,
    now = Date.now,
  } = options;
  const lastAttempt = new WeakMap<AuthSession, number>();

  const onInteraction = (event: Event) => {
    if (!mayOpenPopup(event)) return;
    const time = now();
    const session = getSessions().find(
      (candidate) =>
        isExpiringSoon(candidate, time, windowMs) &&
        time - (lastAttempt.get(candidate) ?? -Infinity) >= cooldownMs,
    );
    if (!session) return;
    lastAttempt.set(session, time);
    session.signIn().catch(() => {
      // A failed refresh is not fatal: the token keeps working until it
      // expires, and then the reconnect bar takes over.
    });
  };

  target.addEventListener("pointerdown", onInteraction, { capture: true });
  target.addEventListener("keydown", onInteraction, { capture: true });
  return () => {
    target.removeEventListener("pointerdown", onInteraction, { capture: true });
    target.removeEventListener("keydown", onInteraction, { capture: true });
  };
}
