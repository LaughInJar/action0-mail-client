import { useEffect, useRef } from "react";
import { sentBytes } from "../../compose/session";
import { asDraftId } from "../../core/ids";
import { earliestSendAt } from "../../core/schedule";
import { useDraftSync } from "../../data/drafts";
import { useRoute, useRouter, useUi, useUiStore } from "../../state/context";
import type { Route } from "../../state/router";
import { hasUnsentMail } from "../../state/uiStore";
import type { Breakpoint } from "../layout/useBreakpoint";
import {
  saveSession,
  sendQueued,
  type ComposeActions,
} from "./useComposeActions";
import { useT } from "../../i18n/context";

/** A draft saves this long after the last edit. */
export const AUTOSAVE_DELAY_MS = 2000;
/**
 * Drafts that carry big files save less often: providers replace
 * drafts as a whole, so every save uploads the files again.
 */
export const LARGE_AUTOSAVE_DELAY_MS = 30_000;
const LARGE_DRAFT_BYTES = 1_000_000;
/**
 * How often a scheduled mail in the composer is checked for its time. A
 * check rather than one timer: it survives a computer that slept.
 */
export const OVERDUE_CHECK_MS = 10_000;

const withoutCompose = (route: NonNullable<Route>): NonNullable<Route> => {
  const { compose, composeAccount, ...rest } = route;
  return rest;
};

/**
 * The composer's background work, independent of whether it's on screen:
 * autosaving, taking the time off a scheduled mail that comes due while it's
 * being edited, sending queued mail when its undo period ends, warning before
 * leaving the page with unsent or unsaved mail, and (on tablets and phones,
 * where the composer is full screen) keeping it in the URL so Back closes it.
 */
export function useComposerEffects(
  breakpoint: Breakpoint,
  actions: ComposeActions,
): void {
  const store = useUiStore();
  const sync = useDraftSync();
  const router = useRouter();
  const t = useT();
  const composer = useUi((state) => state.composer);
  const pendingSends = useUi((state) => state.pendingSends);

  // Autosave: after a pause in editing (re-armed by every edit).
  const dirty =
    composer !== null &&
    !composer.saving &&
    composer.revision > composer.savedRevision;
  const dirtyRevision = dirty ? `${composer.key}:${composer.revision}` : null;
  useEffect(() => {
    if (dirtyRevision === null) return;
    const session = store.getState().composer;
    if (!session) return;
    const delay =
      session.saveError !== undefined || sentBytes(session) > LARGE_DRAFT_BYTES
        ? LARGE_AUTOSAVE_DELAY_MS
        : AUTOSAVE_DELAY_MS;
    const timer = setTimeout(() => {
      const latest = store.getState().composer;
      if (latest) void saveSession(store, sync, latest, t);
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [dirtyRevision, store, sync, t]);

  // A scheduled mail whose time comes while it's being edited mustn't go out
  // half finished, neither from here nor from another action0: a minute
  // before (as late as mail can be scheduled), it becomes an ordinary draft.
  const editing = composer?.schedule ? composer.key : undefined;
  useEffect(() => {
    if (editing === undefined) return;
    const check = () => {
      const { composer: session, updateComposer } = store.getState();
      const sendAt = session?.schedule?.sendAt;
      if (session?.key !== editing || !sendAt) return;
      if (sendAt.getTime() >= earliestSendAt(Date.now())) return;
      updateComposer(editing, { schedule: undefined, overdue: sendAt }, true);
      const latest = store.getState().composer;
      if (latest) void saveSession(store, sync, latest, t);
    };
    check();
    const timer = setInterval(check, OVERDUE_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [editing, store, sync, t]);

  // Send queued mail when its undo period is over.
  useEffect(() => {
    const timers = pendingSends
      .filter((pending) => pending.state === "waiting")
      .map((pending) =>
        setTimeout(
          () => {
            void sendQueued(store, sync, pending.id, t);
          },
          Math.max(0, pending.sendAt - Date.now()),
        ),
      );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [pendingSends, store, sync, t]);

  // Ask before leaving with mail that didn't go out yet or unsaved changes.
  const unsafe = useUi(hasUnsentMail);
  useEffect(() => {
    if (!unsafe) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [unsafe]);

  // The URL: `compose=new|<draftId>` while a full-screen composer is open.
  const fullScreen = breakpoint !== "wide";
  const routeCompose = useRoute()?.compose;
  const key = composer?.key;
  const draftId = composer?.draftId;
  const composerAccount = composer?.accountId;
  const url = useRef<{ key: number | null; started: boolean }>({
    key: null,
    started: false,
  });
  useEffect(() => {
    const state = url.current;
    const current = router.getRoute();
    if (!state.started) {
      state.started = true;
      // A reload with a composer in the URL: reopen its draft.
      if (current?.compose !== undefined && key === undefined) {
        if (current.compose === "new")
          router.navigate(withoutCompose(current), { replace: true });
        else
          actions.resumeDraft(
            current.composeAccount ?? current.accountId,
            asDraftId(current.compose),
          );
        return;
      }
    }
    if (!current) return;

    if (key === undefined) {
      // Closed: take the composer out of the URL again.
      if (current.compose !== undefined) {
        if (state.key !== null && router.canGoBack()) router.back();
        else router.navigate(withoutCompose(current), { replace: true });
      }
      state.key = null;
      return;
    }
    const backPressed = state.key === key && current.compose === undefined;
    if (backPressed && actions.close()) {
      // Closed (and saved).
      state.key = null;
      return;
    }
    if (!fullScreen) {
      // It's docked now (a wider window), so Back is for the page again.
      const own = state.key === key;
      state.key = null;
      if (current.compose === undefined) return;
      if (own && router.canGoBack()) router.back();
      else router.navigate(withoutCompose(current), { replace: true });
      return;
    }
    const value = draftId ?? "new";
    // The draft's account, when it isn't the one in context (a reload resumes it there).
    const composing = {
      ...withoutCompose(current),
      compose: value,
      ...(composerAccount !== undefined && composerAccount !== current.accountId
        ? { composeAccount: composerAccount }
        : {}),
    };
    // It didn't close on Back, but asks: back into the URL.
    if (state.key !== key || backPressed) {
      state.key = key;
      router.navigate(composing, { replace: current.compose !== undefined });
    } else if (
      current.compose !== value ||
      current.composeAccount !== composing.composeAccount
    ) {
      router.navigate(composing, { replace: true });
    }
  }, [
    key,
    draftId,
    composerAccount,
    routeCompose,
    fullScreen,
    router,
    actions,
  ]);
}
