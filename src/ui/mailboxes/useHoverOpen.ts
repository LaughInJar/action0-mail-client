import { useCallback, useEffect, useRef } from "react";
import { messageRef } from "../../core/ids";
import { useUiStore } from "../../state/context";

/** Holding dragged mail over a collapsed tree item this long opens it (ms). */
export const HOVER_OPEN_MS = 1000;

/**
 * Takes the tree item a drag is over (null: none). A collapsed one opens
 * once the drag has stayed on it for a while; another item starts the time
 * over. Only the account of the dragged messages opens: mail can't move
 * between accounts.
 */
export function useHoverOpen(): (item: HTMLElement | null) => void {
  const store = useUiStore();
  const waiting = useRef<{
    readonly key: string;
    readonly timer: ReturnType<typeof setTimeout>;
  }>(undefined);

  const over = useCallback(
    (item: HTMLElement | null) => {
      const { dragging, openForDrag } = store.getState();
      const { key, accountId } = item?.dataset ?? {};
      const opens =
        key !== undefined &&
        item?.getAttribute("aria-expanded") === "false" &&
        dragging?.keys.every(
          (dragged) => messageRef(dragged).accountId === accountId,
        ) === true;
      if (opens && key === waiting.current?.key) return;
      clearTimeout(waiting.current?.timer);
      waiting.current = opens
        ? {
            key,
            timer: setTimeout(() => {
              openForDrag(key);
            }, HOVER_OPEN_MS),
          }
        : undefined;
    },
    [store],
  );

  useEffect(
    () => () => {
      clearTimeout(waiting.current?.timer);
    },
    [],
  );
  return over;
}
