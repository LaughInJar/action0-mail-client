import { useMemo } from "react";
import type {
  EventChanges,
  EventDraft,
  FileProblem,
  SeriesScope,
  UnsentMail,
} from "../../core/calendar";
import type { CalendarSource, PlacedEvent } from "../../data/calendar";
import {
  hasGuests,
  onlyMarks,
  useEventWrites,
  type EventEdit,
} from "../../data/eventEdits";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import { useUiStore } from "../../state/context";
import { errorMessage } from "../common/errorMessage";
import { useAsk } from "../common/useAsk";
import { titleOf } from "./format";
import { showUnsentToast } from "./unsentToast";

interface ReopenOption {
  /**
   * Brings the editor back as it was. If saving fails, the toast offers
   * this and stays, so nothing that was typed is lost.
   */
  readonly reopen?: (why: unknown) => void;
}

/** Uploading files takes a while: leaving the page meanwhile asks first. */
function holdPage(pending: Promise<unknown>) {
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
  };
  const release = () => {
    window.removeEventListener("beforeunload", ask);
  };
  window.addEventListener("beforeunload", ask);
  pending.then(release, release);
}

/** Creating, changing and deleting events, with the questions they need. */
export interface EventActions {
  /** Creates an event; false if a question was cancelled. */
  readonly create: (
    source: CalendarSource,
    draft: EventDraft,
    options?: ReopenOption,
  ) => Promise<boolean>;
  /**
   * Changes an event (asking which occurrences, and whether guests hear
   * about it; neither "this and following" nor the guests for changes of
   * nothing but colour and busy/free); false if a question was cancelled.
   */
  readonly update: (
    placed: PlacedEvent,
    changes: EventChanges,
    options?: {
      /** It's the first of its series ("this and following" is everything). */
      readonly firstOccurrence?: boolean;
      /** The toast says "Moved" (dragging) rather than "Saved". */
      readonly moved?: boolean;
    } & ReopenOption,
  ) => Promise<boolean>;
  /** Deletes an event (asking as {@link update} does); false if cancelled. */
  readonly remove: (
    placed: PlacedEvent,
    options?: { readonly firstOccurrence?: boolean },
  ) => Promise<boolean>;
}

/**
 * Runs event changes the way every change in action0 runs: questions
 * first (which occurrences; Google: tell the guests?), then at once in the
 * calendar with a toast whose Undo (and `z`) takes it back, asking about
 * the guests again. Deleting a meeting from a calendar that always tells
 * the guests (Microsoft) asks first and can't be undone.
 */
export function useEventActions(): EventActions {
  const writes = useEventWrites();
  const ask = useAsk();
  const store = useUiStore();
  const { openExternal } = usePlatform();
  const t = useT();

  return useMemo((): EventActions => {
    const c = t.calendar;
    const showError = (
      prefix: string,
      error: unknown,
      reopen?: ReopenOption["reopen"],
    ) => {
      store.getState().showToast({
        message: `${prefix}: ${errorMessage(error, t)}`,
        tone: "error",
        ...(reopen
          ? {
              sticky: true,
              action: {
                label: c.reopen,
                run: () => {
                  reopen(error);
                },
              },
            }
          : {}),
      });
    };

    /** The change is saved, but the guests don't know: offers to try again. */
    const showUnsent = (
      done: "saved" | "deleted" | "undone",
      unsent: UnsentMail,
      revert?: () => void,
    ) => {
      showUnsentToast(store, t, unsent, {
        message: (why) => c.guestsNotTold(done, why),
        sent: c.guestsTold,
        ...(revert ? { revert } : {}),
      });
    };

    /** The event is saved, but something about its files didn't work out. */
    const onFileProblem = (problem: FileProblem) => {
      const list = new Intl.ListFormat(t.locale);
      store.getState().showToast({
        tone: "error",
        sticky: true,
        ...(problem.kind === "notShared"
          ? {
              message: c.files.notShared(
                problem.name,
                list.format(problem.guests),
              ),
              action: {
                label: c.files.openInDrive,
                run: () => {
                  openExternal(problem.url);
                },
              },
            }
          : { message: c.files.notCopied(list.format(problem.names)) }),
      });
    };

    const askScope = async (
      kind: "change" | "delete",
      firstOccurrence: boolean,
      repeatChanged: boolean,
    ): Promise<SeriesScope | null> => {
      const options = [
        ...(repeatChanged ? [] : [{ value: "this", label: c.scopeThis }]),
        ...(firstOccurrence
          ? []
          : [
              {
                value: "following",
                label: c.scopeFollowing,
                ...(kind === "change"
                  ? { description: c.scopeFollowingHint }
                  : {}),
              },
            ]),
        { value: "all", label: c.scopeAll },
      ];
      if (options.length === 1) return "all";
      const answer = await ask({ title: c.scopeTitle(kind), options });
      return answer === "this" || answer === "following" || answer === "all"
        ? answer
        : null;
    };

    /** Whether guests hear about it: `null` if the question was cancelled. */
    const askNotify = async (
      source: CalendarSource,
      guests: boolean,
      kind: "create" | "change" | "delete",
    ): Promise<boolean | null> => {
      if (!guests) return false;
      if (source.provider.guestNotices === "always") return true;
      // Nothing can tell them (no account sends calendar mail from there).
      if (source.provider.guestNotices === "never") return false;
      const answer = await ask({
        title: c.notifyTitle(kind),
        message: c.notifyMessage,
        options: [
          { value: "send", label: c.send, tone: "primary" },
          { value: "none", label: c.dontSend },
        ],
      });
      return answer === null ? null : answer === "send";
    };

    /**
     * The toast's Undo: waits for the change, asks about the guests again
     * (`kind`: what undoing means for them), takes it back.
     */
    const undoOf =
      (
        pending: Promise<EventEdit>,
        source: CalendarSource,
        guests: boolean,
        kind: "create" | "change" | "delete",
      ) =>
      () => {
        void (async () => {
          let edit: EventEdit;
          try {
            edit = await pending;
          } catch {
            return; // It failed and was rolled back already.
          }
          const notify = await askNotify(source, guests, kind);
          if (notify === null) return;
          try {
            await edit.undo({
              notify,
              onUnsent: (unsent) => {
                showUnsent("undone", unsent);
              },
              onFileProblem,
            });
          } catch (error) {
            showError(t.actions.couldntUndo, error);
          }
        })();
      };

    return {
      create: async (source, draft, { reopen } = {}) => {
        const guests = draft.guests.length > 0;
        const notify = await askNotify(source, guests, "create");
        if (notify === null) return false;
        const pending = writes.create(source, draft, {
          notify,
          onUnsent: (unsent) => {
            showUnsent("saved", unsent, revert);
          },
          onFileProblem,
        });
        if (draft.attachments.length > 0) holdPage(pending);
        const revert = undoOf(pending, source, guests, "delete");
        pending.catch((error: unknown) => {
          showError(c.couldntSave, error, reopen);
        });
        store.getState().showToast({
          message: c.created(draft.title || c.noTitle),
          tone: "info",
          revert,
        });
        return true;
      },

      update: async (placed, changes, options = {}) => {
        const { source, event } = placed;
        // Only your own business: no guests, and no splitting of the series.
        const marks = onlyMarks(changes);
        const scope = event.recurring
          ? await askScope(
              "change",
              marks || (options.firstOccurrence ?? false),
              changes.repeat !== undefined,
            )
          : "all";
        if (scope === null) return false;
        const guests =
          !marks && (hasGuests(event) || (changes.guests?.length ?? 0) > 0);
        const notify = await askNotify(source, guests, "change");
        if (notify === null) return false;
        const pending = writes.update(placed, changes, scope, {
          notify,
          onUnsent: (unsent) => {
            showUnsent("saved", unsent, revert);
          },
          onFileProblem,
        });
        if (changes.attachments) holdPage(pending);
        const revert = undoOf(pending, source, guests, "change");
        pending.catch((error: unknown) => {
          showError(c.couldntSave, error, options.reopen);
        });
        const title = titleOf(
          { ...event, title: changes.title ?? event.title },
          t,
        );
        store.getState().showToast({
          message: options.moved ? c.moved(title) : c.saved(title),
          tone: "info",
          revert,
        });
        return true;
      },

      remove: async (placed, options = {}) => {
        const { source, event } = placed;
        const title = titleOf(event, t);
        const scope = event.recurring
          ? await askScope("delete", options.firstOccurrence ?? false, false)
          : "all";
        if (scope === null) return false;
        const guests = hasGuests(event);
        // Microsoft tells the guests whatever happens: that can't be undone.
        const final = guests && source.provider.guestNotices === "always";
        if (final) {
          const answer = await ask({
            title: c.deleteMeetingTitle(title),
            message: c.deleteMeetingMessage,
            options: [
              { value: "delete", label: t.common.delete, tone: "danger" },
            ],
          });
          if (answer === null) return false;
        }
        const notify = final ? true : await askNotify(source, guests, "delete");
        if (notify === null) return false;
        const pending = writes.remove(placed, scope, {
          notify,
          onUnsent: (unsent) => {
            showUnsent("deleted", unsent, revert);
          },
        });
        const revert = final
          ? undefined
          : undoOf(pending, source, guests, "create");
        pending.catch((error: unknown) => {
          showError(c.couldntDelete, error);
        });
        store.getState().showToast({
          message: c.deleted(title),
          tone: "info",
          ...(revert ? { revert } : {}),
        });
        return true;
      },
    };
  }, [writes, ask, store, openExternal, t]);
}
