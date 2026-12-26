import { useCallback } from "react";
import { timeOf, type EditableEvent } from "../../core/calendar";
import { MailError } from "../../core/errors";
import { useT } from "../../i18n/context";
import { useRouter, useUiStore } from "../../state/context";
import type { EventFormValues } from "../../state/eventForm";
import { useAsk } from "../common/useAsk";
import { dayKey } from "./dates";
import { eventKey } from "./format";
import {
  discardQuestion,
  formKeyOf,
  timesOf,
  type EditorMode,
} from "./formValues";

/** An editor that was closed, as it was. */
export interface ClosedEditor {
  readonly mode: EditorMode;
  readonly values: EventFormValues;
  /** The event as the editor had loaded it. */
  readonly base?: EditableEvent;
}

/**
 * Brings the event editor back with everything that was typed, after saving
 * failed. An event that's gone meanwhile (`why`) comes back as a new one.
 * Asks first if another event with unsaved changes is open.
 */
export function useReopenEditor(): (
  editor: ClosedEditor,
  why: unknown,
) => Promise<void> {
  const router = useRouter();
  const store = useUiStore();
  const ask = useAsk();
  const t = useT();
  return useCallback(
    async ({ mode, values, base }, why) => {
      if (
        store.getState().eventForm?.dirty &&
        (await ask(discardQuestion(t))) === null
      )
        return;
      const gone = why instanceof MailError && why.code === "not-found";
      const placed = mode.kind === "edit" && !gone ? mode.placed : undefined;
      const state = store.getState();
      state.setEventForm({
        key: placed ? formKeyOf(mode) : "new",
        values: placed
          ? values
          : {
              ...values,
              ...(values.repeat === "custom" ? { repeat: "none" } : {}),
              // Files the event had went with it.
              files: values.files.filter((file) => file.content),
            },
        dirty: true,
        ...(placed && base ? { base } : {}),
        // The editor may be open already: it starts over with these values.
        opening: (state.eventForm?.opening ?? 0) + 1,
      });
      const route = router.getCalendarRoute();
      router.openCalendar(
        {
          view: route?.view ?? state.settings.calendarView,
          date: placed
            ? dayKey(new Date(timeOf(placed.event.start)))
            : values.startDate,
          ...(placed
            ? { event: eventKey(placed), edit: true }
            : { create: timesOf(values) }),
        },
        {
          replace: route?.create !== undefined || route?.event !== undefined,
        },
      );
    },
    [router, store, ask, t],
  );
}
