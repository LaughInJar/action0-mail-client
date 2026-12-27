import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDragScroll } from "./useDragScroll";

let dragging = true;
const onScrolled = vi.fn<(x: number, y: number) => void>();

function List() {
  const scroller = useRef<HTMLDivElement>(null);
  useDragScroll({ scroller, dragging: () => dragging, onScrolled });
  return <div ref={scroller} data-testid="list" />;
}

/** The list: 400 px high, from 100 to 500, with 1000 px of content. */
function renderList(scrollTop: number): HTMLElement {
  render(<List />);
  const list = screen.getByTestId("list");
  Object.defineProperties(list, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1000 },
  });
  list.getBoundingClientRect = () => new DOMRect(0, 100, 280, 400);
  list.scrollTop = scrollTop;
  return list;
}

/** A drag event at `y` (jsdom has no DragEvent constructor). */
function drag(
  type: "dragenter" | "dragover" | "dragleave" | "drop",
  y: number,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX: 50,
    clientY: y,
  });
  fireEvent(screen.getByTestId("list"), event);
}

const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

describe("useDragScroll", () => {
  beforeEach(() => {
    dragging = true;
    onScrolled.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("scrolls down near the bottom while the pointer rests, faster at the edge", () => {
    const list = renderList(0);
    drag("dragover", 465);
    pass(500);
    const slow = list.scrollTop;
    expect(slow).toBeGreaterThan(30);
    expect(slow).toBeLessThan(80);
    expect(onScrolled).toHaveBeenLastCalledWith(50, 465);

    drag("dragover", 499);
    pass(500);
    const fast = list.scrollTop - slow;
    expect(fast).toBeGreaterThan(130);
    expect(fast).toBeLessThan(170);
  });

  it("scrolls up near the top, and stops where the list starts", () => {
    const list = renderList(60);
    drag("dragover", 101);
    pass(100);
    expect(list.scrollTop).toBeLessThan(60);
    expect(list.scrollTop).toBeGreaterThan(0);
    pass(1000);
    expect(list.scrollTop).toBe(0);
    const calls = onScrolled.mock.calls.length;
    pass(1000);
    expect(onScrolled).toHaveBeenCalledTimes(calls);
  });

  it("starts when the pointer comes to rest right after entering", () => {
    const list = renderList(0);
    drag("dragenter", 499);
    pass(500);
    expect(list.scrollTop).toBeGreaterThan(130);
  });

  it("stops at the end of the list", () => {
    const list = renderList(580);
    drag("dragover", 499);
    pass(1000);
    expect(list.scrollTop).toBe(600);
  });

  it("doesn't scroll further in", () => {
    const list = renderList(100);
    drag("dragover", 300);
    pass(500);
    expect(list.scrollTop).toBe(100);
  });

  it.each([
    [
      "the pointer moves in",
      () => {
        drag("dragover", 300);
      },
    ],
    [
      "the pointer leaves",
      () => {
        drag("dragleave", 510);
      },
    ],
    [
      "it's dropped",
      () => {
        drag("drop", 499);
      },
    ],
    [
      "the drag ends",
      () => {
        dragging = false;
      },
    ],
  ])("stops when %s", (_, stop) => {
    const list = renderList(0);
    drag("dragover", 499);
    pass(200);
    stop();
    pass(50);
    const { scrollTop } = list;
    expect(scrollTop).toBeGreaterThan(0);
    pass(500);
    expect(list.scrollTop).toBe(scrollTop);
  });

  it("keeps its speed when the browser scrolls too", () => {
    const list = renderList(0);
    drag("dragover", 499);
    for (let i = 0; i < 10; i++) {
      pass(50);
      list.scrollTop += 30;
    }
    pass(20);
    expect(list.scrollTop).toBeLessThan(180);
  });

  it("ignores drags of anything else", () => {
    dragging = false;
    const list = renderList(0);
    drag("dragover", 499);
    pass(500);
    expect(list.scrollTop).toBe(0);
  });
});
