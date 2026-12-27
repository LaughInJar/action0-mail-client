import { useEffect, useRef, type RefObject } from "react";

/** Dragging this close to the top or bottom edge scrolls (px). */
const EDGE = 40;
/** Scroll speed where that zone starts, and right at the edge (px/s). */
const SLOWEST = 80;
const FASTEST = 320;

/** What {@link useDragScroll} needs to know. */
export interface DragScrollOptions {
  /** The element that scrolls. */
  readonly scroller: RefObject<HTMLElement | null>;
  /** Whether something is being dragged that may be dropped inside. */
  readonly dragging: () => boolean;
  /** Scrolled below the resting pointer: something else is under it now. */
  readonly onScrolled: (x: number, y: number) => void;
}

/** The scroll speed for a pointer at `y` (px/s; negative: up). */
function speedAt(y: number, { top, bottom }: DOMRect): number {
  const depth = Math.max(top + EDGE - y, y - (bottom - EDGE));
  if (depth <= 0) return 0;
  const speed = SLOWEST + (FASTEST - SLOWEST) * Math.min(depth / EDGE, 1);
  return y < top + EDGE ? -speed : speed;
}

/**
 * Scrolls while something is dragged (drag and drop) near the top or bottom
 * edge of `scroller`, faster towards the edge, also while the pointer rests.
 * WebKitGTK sends no `dragover` then, so what's under the pointer has to be
 * looked up again in `onScrolled`.
 */
export function useDragScroll(options: DragScrollOptions): void {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const { scroller } = options;

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let pointer: { readonly x: number; readonly y: number } | undefined;
    let frame = 0;
    let before: number | undefined;
    // Kept here and set in every frame: `scrollTop` may round, and browsers
    // that scroll by themselves near the edge mustn't add to it.
    let position = 0;

    const step = (now: number) => {
      frame = 0;
      if (!pointer || !latest.current.dragging()) return;
      const speed = speedAt(pointer.y, element.getBoundingClientRect());
      const end = element.scrollHeight - element.clientHeight;
      if (speed === 0 || (speed < 0 ? position <= 0 : position >= end)) return;
      const seconds = before === undefined ? 0 : (now - before) / 1000;
      before = now;
      position = Math.min(Math.max(position + speed * seconds, 0), end);
      element.scrollTop = position;
      latest.current.onScrolled(pointer.x, pointer.y);
      frame = requestAnimationFrame(step);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = undefined;
    };
    const onDrag = (event: DragEvent) => {
      if (!latest.current.dragging()) return;
      pointer = { x: event.clientX, y: event.clientY };
      if (frame) return;
      before = undefined;
      position = element.scrollTop;
      frame = requestAnimationFrame(step);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!element.contains(event.relatedTarget as Node | null)) stop();
    };

    // Browsers send only this when the pointer comes to rest on something new.
    element.addEventListener("dragenter", onDrag);
    element.addEventListener("dragover", onDrag);
    element.addEventListener("dragleave", onDragLeave);
    element.addEventListener("drop", stop);
    return () => {
      stop();
      element.removeEventListener("dragenter", onDrag);
      element.removeEventListener("dragover", onDrag);
      element.removeEventListener("dragleave", onDragLeave);
      element.removeEventListener("drop", stop);
    };
  }, [scroller]);
}
