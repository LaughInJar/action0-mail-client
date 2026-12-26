import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../test/renderApp";

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });

/** jsdom has no layout: the reader toolbar gets `width`, buttons 36px. */
function layOut(width: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.getAttribute("role") === "group" ? width : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.getAttribute("aria-hidden") === "true" ? 36 : 0;
    },
  );
  const observers: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly #callback: () => void;
      constructor(callback: () => void) {
        this.#callback = callback;
        observers.push(callback);
      }
      observe() {
        this.#callback();
      }
      disconnect() {
        return undefined;
      }
    },
  );
  return observers;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const toolbar = () => screen.getByRole("group", { name: "Message actions" });
const buttons = () =>
  within(toolbar())
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

describe("the reader toolbar", () => {
  it("shows every button when there's room; ⋯ keeps the menu-only entries", async () => {
    layOut(800);
    const { user } = renderApp();
    await subject("Welcome to the demo");
    expect(buttons()).toContain("Forward (f)");
    expect(buttons()).not.toContain("Show original (Ctrl+U)");
    await user.click(
      within(toolbar()).getByRole("button", { name: "More actions" }),
    );
    expect(
      within(screen.getByRole("menu", { name: "More actions" }))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Show original (Ctrl+U)",
      "Print (Ctrl+P)",
      "Filter mail like this",
    ]);
  });

  it("puts what doesn't fit into ⋯, by priority, and runs it from there", async () => {
    layOut(300);
    const { user } = renderApp();
    await subject("Welcome to the demo");
    expect(buttons()).toEqual([
      "Reply (r)",
      "Archive (a)",
      "Move to Trash (Delete)",
      "Snooze (h)",
      "Unstar (s)",
      "Mark as read (Shift+I)",
      "More actions",
    ]);
    await user.click(
      within(toolbar()).getByRole("button", { name: "More actions" }),
    );
    const menu = screen.getByRole("menu", { name: "More actions" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Reply all (Shift+R)",
      "Forward (f)",
      "Report spam (Shift+S)",
      "Move to… (v)",
      "Labels… (l)",
      "Show original (Ctrl+U)",
      "Print (Ctrl+P)",
      "Filter mail like this",
    ]);
    // The first item has focus; the arrow keys move it, Esc closes.
    await waitFor(() => {
      expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus();
    });
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    expect(
      await screen.findByRole("dialog", { name: /Labels/ }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(
      within(toolbar()).getByRole("button", { name: "More actions" }),
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      within(toolbar()).getByRole("button", { name: "More actions" }),
    ).toHaveFocus();
  });

  it("keeps ⋯ within the window, however many entries it has", async () => {
    layOut(300);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 120, 224, 900),
    );
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.click(
      within(toolbar()).getByRole("button", { name: "More actions" }),
    );
    const menu = screen.getByRole("menu", { name: "More actions" });
    expect(menu.style.getPropertyValue("--menu-top")).toBe("120px");
    expect(menu).toHaveClass("overflow-y-auto");
  });

  it("moves Snooze into ⋯ before Reply", async () => {
    layOut(260);
    renderApp();
    await subject("Welcome to the demo");
    expect(buttons()).toEqual([
      "Reply (r)",
      "Archive (a)",
      "Move to Trash (Delete)",
      "Unstar (s)",
      "Mark as read (Shift+I)",
      "More actions",
    ]);
  });

  it("measures again when the toolbar gets wider", async () => {
    const observers = layOut(300);
    renderApp();
    await subject("Welcome to the demo");
    expect(buttons()).not.toContain("Forward (f)");
    layOut(800);
    act(() => {
      for (const observer of observers) observer();
    });
    expect(buttons()).toContain("Forward (f)");
  });
});
