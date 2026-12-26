import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { MessageKey } from "../../core/ids";
import { useMediaQuery } from "../layout/useBreakpoint";
import type { SwipeItem } from "./swipeActions";

/** Where a row is swiped to. */
export type SwipeSide = "left" | "right";

/** A row being swiped (or on its way out or back): the strip behind it. */
export interface RowSwipe {
  readonly side: SwipeSide;
  readonly item: SwipeItem;
  /** Far enough: letting go runs the action. */
  readonly armed: boolean;
}

/** Movement that decides between swiping and scrolling. */
const LOCK_PX = 10;
/** Share of the row's width from which letting go runs the action. */
const COMMIT = 0.4;
/** Armed rows stay armed down to this share, so a still finger doesn't flicker. */
const DISARM = 0.36;
/** A flick (px per ms) runs it too, from this distance on. */
const FLICK_SPEED = 0.5;
const FLICK_PX = 40;
/** How far back the speed is measured. */
const SPEED_MS = 100;
/** The screen's edges belong to the system's back gesture. */
const EDGE_PX = 20;

const OUT_MS = 150;
const COLLAPSE_MS = 120;
const BACK_MS = 200;
/** A row that's still there after this wasn't taken out of the list: it comes back. */
const GONE_MS = 600;

interface Track {
  readonly pointerId: number;
  readonly key: MessageKey;
  readonly row: HTMLElement;
  readonly x: number;
  readonly y: number;
  readonly items: Partial<Record<SwipeSide, SwipeItem | undefined>>;
  readonly samples: { readonly at: number; readonly x: number }[];
  locked: boolean;
  armed: boolean;
  offset: number;
  /** The strip as last shown. */
  strip: RowSwipe | undefined;
}

/** The part of a row that moves (what's behind it stays). */
const contentOf = (row: HTMLElement): HTMLElement | null =>
  row.querySelector<HTMLElement>("[data-row-content]");

const shiftOf = (px: number) => `translateX(${String(px)}px)`;

/** The finger's speed at the end, in px per ms (negative: to the left). */
function speedOf({ samples }: Track): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((sample) => last.at - sample.at <= SPEED_MS);
  if (!first || last.at === first.at) return 0;
  return (last.x - first.x) / (last.at - first.at);
}

/** Options of {@link useRowSwipe}. */
export interface RowSwipeOptions {
  /** What swiping a row to a side does; undefined: the row doesn't move there. */
  readonly itemOf: (key: MessageKey, side: SwipeSide) => SwipeItem | undefined;
  /** Whether a swipe may start now (not while several rows are selected). */
  readonly enabled: () => boolean;
}

/**
 * Swiping list rows sideways with a finger. Spread the returned handlers on
 * the list, whose rows have `data-row-key` and a `data-row-content` that
 * moves. The finger moves that element directly; `swipes` (which rows show
 * a strip) only changes when the strip does. Call `consumeClick()` in the
 * click handler to swallow a click that ends a swipe.
 */
export function useRowSwipe({ itemOf, enabled }: RowSwipeOptions) {
  const [swipes, setSwipes] = useState<ReadonlyMap<MessageKey, RowSwipe>>(
    () => new Map(),
  );
  const track = useRef<Track | null>(null);
  /** Rows on their way out: not to be swiped again. */
  const leaving = useRef(new Set<MessageKey>());
  const swiped = useRef(false);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
    };
  }, []);

  const show = (key: MessageKey, swipe: RowSwipe | undefined) => {
    setSwipes((current) => {
      if (!swipe && !current.has(key)) return current;
      const next = new Map(current);
      if (swipe) next.set(key, swipe);
      else next.delete(key);
      return next;
    });
  };
  /** Clears the strip later, unless the list is gone by then. */
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      run();
    }, ms);
    timers.current.add(timer);
  };

  const canAnimate = (element: HTMLElement) =>
    !still && typeof element.animate === "function";

  /** The row goes back to its place. */
  const springBack = ({ key, row, offset }: Track) => {
    const content = contentOf(row);
    if (content) content.style.transform = "";
    if (!content || offset === 0 || !canAnimate(content)) {
      show(key, undefined);
      return;
    }
    content.animate([{ transform: shiftOf(offset) }, { transform: "none" }], {
      duration: BACK_MS,
      easing: "ease-out",
    });
    later(() => {
      // Unless it's being swiped again already.
      const now = track.current;
      if (now?.key !== key || !now.locked) show(key, undefined);
    }, BACK_MS);
  };

  /** The row slides out and closes up, then the action runs. */
  const slideOut = (done: Track, side: SwipeSide, item: SwipeItem) => {
    const { key, row, offset } = done;
    const content = contentOf(row);
    if (!content || !canAnimate(content)) {
      springBack(done);
      item.run(row);
      return;
    }
    leaving.current.add(key);
    const width = row.offsetWidth * (side === "left" ? -1 : 1);
    const animations = [
      content.animate(
        [{ transform: shiftOf(offset) }, { transform: shiftOf(width) }],
        { duration: OUT_MS, easing: "ease-out", fill: "forwards" },
      ),
      row.animate(
        [
          { height: `${String(row.offsetHeight)}px` },
          { height: "0px", borderBottomWidth: "0px" },
        ],
        {
          delay: OUT_MS,
          duration: COLLAPSE_MS,
          easing: "ease-in-out",
          fill: "forwards",
        },
      ),
    ];
    content.style.transform = "";
    // Runs even if the list goes away meanwhile: it was decided.
    setTimeout(() => {
      item.run(row);
      // Still there: nothing was changed, or it failed at once.
      later(() => {
        leaving.current.delete(key);
        for (const animation of animations) animation.cancel();
        show(key, undefined);
      }, GONE_MS);
    }, OUT_MS + COLLAPSE_MS);
  };

  const cancel = () => {
    const current = track.current;
    track.current = null;
    if (current?.locked) springBack(current);
  };

  return {
    /** The rows with a strip behind them. */
    swipes,
    cancel,
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      swiped.current = false;
      // A second finger ends it (and nothing is left of one that got lost).
      cancel();
      if (event.pointerType !== "touch" || !event.isPrimary || !enabled())
        return;
      const { clientX: x, clientY: y, pointerId, timeStamp: at } = event;
      if (x < EDGE_PX || x > window.innerWidth - EDGE_PX) return;
      const row = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-row-key]",
      );
      const key = row?.dataset.rowKey as MessageKey | undefined;
      if (!row || key === undefined || leaving.current.has(key)) return;
      track.current = {
        pointerId,
        key,
        row,
        x,
        y,
        items: {},
        samples: [{ at, x }],
        locked: false,
        armed: false,
        offset: 0,
        strip: undefined,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = track.current;
      if (current?.pointerId !== event.pointerId) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (!current.locked) {
        if (Math.hypot(dx, dy) <= LOCK_PX) return;
        // Up or down: the browser scrolls.
        if (Math.abs(dx) <= Math.abs(dy)) {
          track.current = null;
          return;
        }
        current.locked = true;
        swiped.current = true;
        // The row may redraw what's under the finger; the list stays.
        if ("setPointerCapture" in event.currentTarget)
          event.currentTarget.setPointerCapture(event.pointerId);
      }
      current.samples.push({ at: event.timeStamp, x: event.clientX });
      if (current.samples.length > 20) current.samples.shift();

      const side: SwipeSide = dx < 0 ? "left" : "right";
      if (!(side in current.items))
        current.items[side] = itemOf(current.key, side);
      const item = current.items[side];
      // Starts from where the direction was decided, so nothing jumps.
      const moved = Math.max(0, Math.abs(dx) - LOCK_PX);
      const width = current.row.offsetWidth;
      const offset = item ? Math.min(moved, width) : 0;
      const armed =
        offset > 0 && offset >= width * (current.armed ? DISARM : COMMIT);
      if (armed && !current.armed && "vibrate" in navigator)
        navigator.vibrate(10);
      current.armed = armed;
      current.offset = side === "left" ? -offset : offset;
      const content = contentOf(current.row);
      if (content)
        content.style.transform = offset === 0 ? "" : shiftOf(current.offset);
      const strip = item && offset > 0 ? { side, item, armed } : undefined;
      const { strip: shown } = current;
      if (
        shown?.side !== strip?.side ||
        shown?.item !== strip?.item ||
        shown?.armed !== strip?.armed
      ) {
        current.strip = strip;
        show(current.key, strip);
      }
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const current = track.current;
      if (current?.pointerId !== event.pointerId) return;
      track.current = null;
      if (!current.locked) return;
      // A finger that rested before it lifted has no speed.
      current.samples.push({ at: event.timeStamp, x: event.clientX });
      const { offset } = current;
      const side: SwipeSide = offset < 0 ? "left" : "right";
      const item = current.items[side];
      // Towards the side it was swiped to; back: it was thought better of.
      const speed = speedOf(current) * (side === "left" ? -1 : 1);
      const runs =
        speed > -FLICK_SPEED &&
        (current.armed ||
          (speed >= FLICK_SPEED && Math.abs(offset) >= FLICK_PX));
      if (!item || offset === 0 || !runs) {
        springBack(current);
        return;
      }
      if (item.leaves) {
        slideOut(current, side, item);
        return;
      }
      springBack(current);
      item.run(current.row);
    },
    onPointerCancel: cancel,
    /** True (once) if the current click ends a swipe. */
    consumeClick: (): boolean => {
      const wasSwipe = swiped.current;
      swiped.current = false;
      return wasSwipe;
    },
  };
}
