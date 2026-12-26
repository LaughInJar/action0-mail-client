import { describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../test/memoryStorage";
import { mergeChange } from "./sharedStorage";
import { createUiStore, UI_STATE_KEY } from "./uiStore";

describe("mergeChange", () => {
  it("applies only what changed here, field by field", () => {
    const base = { a: 1, b: { x: 1, y: 1 }, gone: 1, list: [1] };
    const own = { a: 1, b: { x: 2, y: 1 }, list: [1, 2], added: 3 };
    const stored = { a: 9, b: { x: 1, y: 9, z: 9 }, gone: 9, list: [9] };
    expect(mergeChange(base, own, stored)).toEqual({
      a: 9,
      b: { x: 2, y: 9, z: 9 },
      list: [1, 2],
      added: 3,
    });
    expect(mergeChange(undefined, own, undefined)).toEqual(own);
  });
});

describe("the UI state of two tabs", () => {
  const settingsOf = (storage: Storage) =>
    (
      JSON.parse(storage.getItem(UI_STATE_KEY) ?? "{}") as {
        state: { settings: Record<string, unknown> };
      }
    ).state.settings;

  it("isn't written back by a tab that still has the old one", () => {
    const storage = new MemoryStorage();
    const here = createUiStore(storage);
    const there = createUiStore(storage);
    there.getState().updateSettings({ density: "compact" });
    there.getState().markReminder("e1", {
      dismissed: true,
      ends: Date.now() + 60_000,
    });
    // Hasn't heard of it yet, and changes something else.
    here.getState().updateSettings({ conversations: true });
    here.getState().setListOrder("oldest");
    expect(settingsOf(storage)).toMatchObject({
      density: "compact",
      conversations: true,
    });
    const next = createUiStore(storage).getState();
    expect(next.settings.density).toBe("compact");
    expect(next.settings.conversations).toBe(true);
    expect(Object.keys(next.reminderMarks)).toEqual(["e1"]);
    expect(next.listOrder).toBe("oldest");
  });

  it("is taken over but for the layout, without writing it again", () => {
    const storage = new MemoryStorage();
    const here = createUiStore(storage);
    const there = createUiStore(storage);
    const { trustedSenders } = here.getState().settings;
    there.getState().updateSettings({ density: "compact" });
    there.getState().setAccountColors({ "gmail:a@x": 3 });
    there.getState().setTheme("dark");
    there.getState().setListOrder("oldest");
    const write = vi.spyOn(storage, "setItem");
    here.getState().adoptStored();
    const state = here.getState();
    expect(state.settings.density).toBe("compact");
    // What's the same stays the same object: nothing re-renders for it.
    expect(state.settings.trustedSenders).toBe(trustedSenders);
    expect(state.accountColors).toEqual({ "gmail:a@x": 3 });
    expect(state.theme).toBe("dark");
    expect(state.listOrder).toBe("newest");
    expect(write).not.toHaveBeenCalled();
  });

  it("is only written when it changes", () => {
    const storage = new MemoryStorage();
    const store = createUiStore(storage);
    const write = vi.spyOn(storage, "setItem");
    store.getState().setHelpOpen(true);
    store.getState().setFolderFilter("in");
    expect(write).not.toHaveBeenCalled();
    store.getState().updateSettings({ density: "compact" });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
