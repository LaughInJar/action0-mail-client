import { useCallback } from "react";
import { useDraftSync } from "../../data/drafts";
import { useT } from "../../i18n/context";
import { useUiStore } from "../../state/context";
import { deviceIdOf } from "../../state/device";
import type { UiStore } from "../../state/uiStore";
import { useAsk } from "../common/useAsk";
import { errorMessage } from "../common/errorMessage";
import { saveSession, sendQueued } from "../composer/useComposeActions";

/** Resolves once no mail is on its way out any more (sent, or failed). */
function sendingDone(store: UiStore): Promise<void> {
  const sending = () =>
    store.getState().pendingSends.some((p) => p.state === "sending");
  if (!sending()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = store.subscribe(() => {
      if (sending()) return;
      stop();
      resolve();
    });
  });
}

/**
 * Makes sure that no mail is lost when the desktop app quits, restarts
 * for an update or reloads its interface: unsaved text is saved as a draft without asking, and a
 * scheduled mail the server gave back to be edited goes back onto its
 * queue; for mail that didn't go out yet, the user chooses between sending
 * it now and keeping it as a draft. Resolves with whether the app may leave: not if
 * the user cancels, or if saving or sending fails (the queue bar and the
 * composer say why).
 */
export function useLeave(): (
  why: "quit" | "update" | "reload",
) => Promise<boolean> {
  const store = useUiStore();
  const sync = useDraftSync();
  const ask = useAsk();
  const t = useT();
  return useCallback(
    async (why) => {
      const d = t.desktop.leaving;

      const composer = store.getState().composer;
      if (composer) await saveSession(store, sync, composer, t);
      const { composer: saved } = store.getState();
      if (saved?.saveError !== undefined) {
        const answer = await ask({
          title: d.unsavedTitle,
          message: d.unsavedMessage(saved.saveError),
          options: [{ value: "leave", label: d.anyway[why], tone: "danger" }],
        });
        if (answer !== "leave") return false;
      }

      if (saved?.held && saved.schedule) {
        const plan = { ...saved.schedule, by: deviceIdOf(store) };
        try {
          await sync.schedule(
            saved.key,
            saved.accountId,
            { ...saved, schedule: plan },
            saved.draftId,
            plan,
          );
          store.getState().closeComposer(saved.key);
        } catch (error) {
          const answer = await ask({
            title: d.unscheduledTitle(
              saved.subject.trim() || t.common.noSubject,
            ),
            message: d.unscheduledMessage(errorMessage(error, t)),
            options: [{ value: "leave", label: d.anyway[why], tone: "danger" }],
          });
          if (answer !== "leave") return false;
        }
      }

      const unsent = store
        .getState()
        .pendingSends.filter((pending) => pending.state !== "sending");
      if (unsent.length > 0) {
        const [first] = unsent;
        const answer = await ask({
          title:
            unsent.length === 1 && first
              ? d.unsentTitle(
                  first.session.subject.trim() || t.common.noSubject,
                )
              : d.unsentTitleMany(unsent.length),
          options: [
            { value: "send", label: d.send[why], tone: "primary" },
            { value: "draft", label: d.draft[why] },
          ],
        });
        if (answer === null) return false;
        // Meanwhile some may have gone out: only what's still there counts.
        const left = store
          .getState()
          .pendingSends.filter((pending) => pending.state !== "sending");
        if (answer === "send") {
          await Promise.all(
            left.map((pending) => sendQueued(store, sync, pending.id, t)),
          );
        } else {
          for (const { id, session } of left) {
            // So that it doesn't go out when its undo period ends meanwhile.
            store.getState().markPendingSend(id, { state: "sending" });
            try {
              await sync.save(
                session.key,
                session.accountId,
                session,
                session.draftId,
              );
              store.getState().takePendingSend(id);
            } catch (error) {
              store.getState().markPendingSend(id, {
                state: "failed",
                failure: errorMessage(error, t),
              });
            }
          }
        }
      }
      await sendingDone(store);
      return store.getState().pendingSends.length === 0;
    },
    [ask, store, sync, t],
  );
}
