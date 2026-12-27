import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageRef, type MessageKey } from "../core/ids";
import { UI_STATE_KEY } from "../state/uiStore";
import { demoHash, renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

const WIDTH = 400;

const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const option = (name: RegExp) => screen.findByRole("option", { name });
const strip = (row: HTMLElement) =>
  row.querySelector<HTMLElement>("[data-swipe]");
const content = (row: HTMLElement) => {
  const found = row.querySelector<HTMLElement>("[data-row-content]");
  if (!found) throw new Error("No row content");
  return found;
};
const pause = (ms: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)));

const finger = (x: number, y = 100) => ({
  pointerType: "touch",
  pointerId: 1,
  isPrimary: true,
  clientX: x,
  clientY: y,
});

interface Gesture {
  readonly from?: number;
  readonly dy?: number;
  /** Lifts while still moving; else the finger rests first. */
  readonly flick?: boolean;
}

/** Puts a finger down and moves it by `dx`, without lifting it. */
function drag(row: Element, dx: number, { from = 500, dy = 0 }: Gesture = {}) {
  fireEvent.pointerDown(row, finger(from));
  for (const part of [0.25, 0.5, 0.75, 1])
    fireEvent.pointerMove(row, finger(from + dx * part, 100 + dy * part));
}

async function swipe(row: Element, dx: number, gesture: Gesture = {}) {
  drag(row, dx, gesture);
  await pause(gesture.flick ? 20 : 150);
  const { from = 500, dy = 0 } = gesture;
  fireEvent.pointerUp(row, finger(from + dx, 100 + dy));
}

/** Settings, as saved by an earlier visit. */
const withSettings = (settings: Record<string, unknown>) => {
  window.localStorage.setItem(
    UI_STATE_KEY,
    JSON.stringify({ state: { settings }, version: 0 }),
  );
};

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(WIDTH);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("swiping a message row", () => {
  it("archives to the left, undoable", async () => {
    const { user } = renderApp({ viewport: "narrow" });
    await swipe(await option(/New logo draft/), -240);
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: /New logo draft/ }),
      ).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(await option(/New logo draft/)).toBeInTheDocument();
  });

  it("marks read and unread to the right, and the row stays", async () => {
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    const isUnread = () => within(row).queryByText("Unread,") !== null;
    const unread = isUnread();
    drag(row, 240);
    expect(strip(row)).toHaveTextContent(unread ? "Read" : "Unread");
    await pause(150);
    fireEvent.pointerUp(row, finger(740));
    expect(await toastText(/^Marked 1 message/)).toBeInTheDocument();
    await waitFor(() => {
      expect(isUnread()).toBe(!unread);
    });
    expect(row).toBeInTheDocument();
    expect(strip(row)).toBeNull();
  });

  it("follows the finger, and only runs past the threshold", async () => {
    const vibrate = vi.fn();
    vi.stubGlobal(
      "navigator",
      new Proxy(navigator, {
        get: (target, key) =>
          key === "vibrate" ? vibrate : (Reflect.get(target, key) as unknown),
        has: (target, key) => key === "vibrate" || key in target,
      }),
    );
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    drag(row, -100);
    // 10 px decided the direction.
    expect(content(row).style.transform).toBe("translateX(-90px)");
    expect(strip(row)).toHaveTextContent("Archive");
    expect(strip(row)).toHaveAttribute("data-swipe", "moving");
    expect(vibrate).not.toHaveBeenCalled();

    fireEvent.pointerMove(row, finger(320));
    expect(strip(row)).toHaveAttribute("data-swipe", "armed");
    expect(vibrate).toHaveBeenCalledTimes(1);

    // Thought better of it.
    fireEvent.pointerMove(row, finger(420));
    expect(strip(row)).toHaveAttribute("data-swipe", "moving");
    await pause(150);
    fireEvent.pointerUp(row, finger(420));
    expect(strip(row)).toBeNull();
    expect(content(row).style.transform).toBe("");
    // The click that may follow doesn't open the mail either.
    const { hash } = window.location;
    fireEvent.click(row, { detail: 1 });
    expect(window.location.hash).toBe(hash);
    expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument();
  });

  it("runs on a flick, but not when it's thrown back", async () => {
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    // Far enough, but on its way back.
    drag(row, -300);
    await pause(150);
    fireEvent.pointerMove(row, finger(200));
    await pause(20);
    fireEvent.pointerUp(row, finger(290));
    expect(strip(row)).toBeNull();
    expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument();

    await swipe(row, -80, { flick: true });
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
  });

  it("leaves scrolling, the screen's edge, the mouse and a second finger alone", async () => {
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    await swipe(row, -200, { dy: 260 });
    await swipe(row, 240, { from: 5 });
    fireEvent.pointerDown(row, { ...finger(500), pointerType: "mouse" });
    fireEvent.pointerMove(row, { ...finger(200), pointerType: "mouse" });
    expect(strip(row)).toBeNull();
    fireEvent.pointerUp(row, { ...finger(200), pointerType: "mouse" });

    drag(row, -240);
    expect(strip(row)).not.toBeNull();
    fireEvent.pointerDown(row, {
      ...finger(300),
      pointerId: 2,
      isPrimary: false,
    });
    expect(strip(row)).toBeNull();
    fireEvent.pointerUp(row, finger(260));

    // The browser took over (or a call came in).
    drag(row, -240);
    fireEvent.pointerCancel(row, finger(260));
    expect(strip(row)).toBeNull();
    await pause(50);
    expect(screen.queryByText(/^(Archived|Marked)/)).not.toBeInTheDocument();
  });

  it("is off while several rows are selected", async () => {
    const { services } = renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    act(() => {
      const key = row.dataset.rowKey;
      services.uiStore.getState().toggle(key as never);
    });
    drag(row, -240);
    expect(strip(row)).toBeNull();
  });

  it("doesn't turn into a menu, and a long press doesn't turn into a swipe", async () => {
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    drag(row, -60);
    await pause(600);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.pointerUp(row, finger(440));

    fireEvent.pointerDown(row, finger(500));
    await pause(600);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    fireEvent.pointerMove(row, finger(200));
    expect(strip(row)).toBeNull();
  });
});

describe("what a swipe means in a list", () => {
  it("doesn't archive what isn't in the Inbox", async () => {
    renderApp({ viewport: "narrow", hash: demoHash("sent") });
    const [row] = await screen.findAllByRole("option");
    if (!row) throw new Error("Nothing in Sent");
    drag(row, -300);
    expect(strip(row)).toBeNull();
    expect(content(row).style.transform).toBe("");
    // The other side still works, without lifting the finger.
    fireEvent.pointerMove(row, finger(700));
    expect(strip(row)).not.toBeNull();
    fireEvent.pointerCancel(row, finger(700));
  });

  it("restores in the Trash when it's set to delete", async () => {
    withSettings({ swipeLeft: "trash" });
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    drag(row, -240);
    expect(strip(row)).toHaveTextContent("Delete");
    await pause(150);
    fireEvent.pointerUp(row, finger(260));
    expect(await toastText(/Moved 1 message to Trash/)).toBeInTheDocument();

    act(() => {
      window.location.hash = demoHash("trash");
    });
    const trashed = await option(/New logo draft/);
    drag(trashed, -240);
    expect(strip(trashed)).toHaveTextContent("Restore");
    await pause(150);
    fireEvent.pointerUp(trashed, finger(260));
    expect(await toastText(/^Restored 1 message/)).toBeInTheDocument();
  });

  it("stars, snoozes and moves the row it was on", async () => {
    withSettings({ swipeLeft: "star", swipeRight: "snooze" });
    const { user, services } = renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    const key = row.dataset.rowKey as MessageKey;
    await swipe(row, -240);
    expect(
      await toastText(/^(Starred|Unstarred) 1 message/),
    ).toBeInTheDocument();

    await swipe(row, 240);
    const sheet = await screen.findByRole("dialog", { name: /Snooze/ });
    expect(services.uiStore.getState().snoozeMenu?.keys).toEqual([key]);
    // Tomorrow and "Pick date & time…": on Sunday evenings there are no others.
    expect(within(sheet).getAllByRole("menuitem").length).toBeGreaterThan(1);
    await user.keyboard("{Escape}");

    act(() => {
      services.uiStore.getState().updateSettings({ swipeLeft: "move" });
    });
    await swipe(row, -240);
    expect(services.uiStore.getState().picker).toMatchObject({
      mode: "move",
      ids: [messageRef(key).messageId],
    });
  });

  it("does nothing on a side set to Nothing", async () => {
    withSettings({ swipeLeft: "none" });
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    drag(row, -300);
    expect(strip(row)).toBeNull();
  });

  it("acts on the whole conversation", async () => {
    withSettings({ conversations: true });
    renderApp({ viewport: "narrow" });
    await swipe(await option(/New logo draft/), -240);
    expect(await toastText("Archived 1 conversation")).toBeInTheDocument();
  });

  it("acts in the row's account in All inboxes", async () => {
    const { services } = renderApp({ viewport: "narrow", workAccount: true });
    const rows = await screen.findAllByRole("option", {
      name: /in demo@work\.example/,
    });
    const row = rows[0];
    if (!row) throw new Error("Nothing of the work account");
    const key = row.dataset.rowKey;
    await swipe(row, -240);
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        document.querySelectorAll(`[data-row-key='${key ?? ""}']`),
      ).toHaveLength(0);
    });
    expect(services.uiStore.getState().selectedIds.size).toBe(0);
  });
});

describe("the row's way out", () => {
  /** Counts animations instead of playing them (jsdom has none). */
  const animated = () => {
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: animate,
    });
    return animate;
  };
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("slides out before the mail is archived", async () => {
    const animate = animated();
    renderApp({ viewport: "narrow" });
    const row = await option(/New logo draft/);
    await swipe(row, -240);
    // The row, and the space it took.
    expect(animate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/^Archived/)).not.toBeInTheDocument();
    // It can't be swiped again on its way out.
    drag(row, 240);
    expect(strip(row)).toHaveTextContent("Archive");
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
  });

  it("is archived even if another list is opened meanwhile", async () => {
    animated();
    renderApp({ viewport: "narrow" });
    await swipe(await option(/New logo draft/), -240);
    act(() => {
      window.location.hash = demoHash("sent");
    });
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
  });

  it("springs back where archived mail stays in the list", async () => {
    const animate = animated();
    renderApp({ viewport: "narrow", hash: demoHash("all") });
    const row = await option(/New logo draft/);
    await swipe(row, -240);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
    await waitFor(() => {
      expect(strip(row)).toBeNull();
    });
    expect(row).toBeInTheDocument();
  });

  it("doesn't move by itself with reduced motion", async () => {
    const animate = animated();
    renderApp({ viewport: "narrow" });
    const known = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) =>
      // "(any-pointer: coarse)" matches here.
      known(query.includes("reduced-motion") ? "(any-pointer: coarse)" : query),
    );
    act(() => {
      window.location.hash = demoHash("inbox");
    });
    await swipe(await option(/New logo draft/), -240);
    expect(await toastText("Archived 1 message")).toBeInTheDocument();
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("the setting", () => {
  it("chooses what each side does, on touch screens", async () => {
    const { user, services } = renderApp({ viewport: "narrow" });
    await option(/New logo draft/);
    act(() => {
      services.router.openSettings();
    });
    // Settings loads on first use, which can take a while.
    const left = await screen.findByRole(
      "combobox",
      { name: "To the left" },
      { timeout: 5000 },
    );
    expect(left).toHaveValue("archive");
    expect(screen.getByRole("combobox", { name: "To the right" })).toHaveValue(
      "read",
    );
    await user.selectOptions(left, "Delete");
    expect(services.uiStore.getState().settings.swipeLeft).toBe("trash");
  });

  it("isn't there without a touch screen", async () => {
    const { user } = renderApp();
    await user.click(await screen.findByRole("button", { name: /^Settings/ }));
    expect(
      await screen.findByRole("group", { name: /After archiving/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "To the left" }),
    ).not.toBeInTheDocument();
  });
});
