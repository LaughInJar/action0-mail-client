import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LATER_MS, useLater } from "./useLater";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useLater", () => {
  it("hides an offer for a day, or until there's something newer", () => {
    const { result, rerender } = renderHook(
      ({ version }: { version: string | undefined }) => useLater(version),
      { initialProps: { version: undefined as string | undefined } },
    );
    expect(result.current.hidden).toBe(false);
    rerender({ version: "0.2.0" });
    expect(result.current.hidden).toBe(false);
    act(() => {
      result.current.later();
    });
    expect(result.current.hidden).toBe(true);
    act(() => {
      vi.advanceTimersByTime(LATER_MS - 1);
    });
    expect(result.current.hidden).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.hidden).toBe(false);

    act(() => {
      result.current.later();
    });
    rerender({ version: "0.3.0" });
    expect(result.current.hidden).toBe(false);
  });
});
