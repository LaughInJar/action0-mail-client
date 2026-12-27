import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { loadAccounts } from "../accounts/accountStorage";
import { WORK_EMAIL } from "../providers/fake/demoWork";
import { DEMO_ACCOUNT, DEMO_WORK_ACCOUNT } from "../providers/fake/module";
import { renderApp } from "../test/renderApp";

const DEMO_EMAIL = DEMO_ACCOUNT.email;

/** An account's header in the folder tree. */
const header = (email: string) =>
  screen.findByRole("treeitem", { name: new RegExp(`^${email}`) });
const emails = () =>
  screen
    .getAllByRole("treeitem")
    .map((item) => item.textContent)
    .filter((text) => text.includes("@"));
const stored = () => loadAccounts(window.localStorage).map(({ id }) => id);
const toast = () =>
  screen.findByText("Account moved", { selector: "div[aria-live] span" });

/** Both demo accounts, their folders loaded. */
async function start(options: Parameters<typeof renderApp>[0] = {}) {
  const rendered = renderApp({ workAccount: true, ...options });
  await screen.findByRole("treeitem", { name: /^Receipts/ });
  await screen.findByRole("treeitem", { name: /^Deleted Items/ });
  expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
  return rendered;
}

/** Fires a drag event (jsdom has no DragEvent constructor); true if it was taken. */
function drag(type: string, element: Element) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    dataTransfer: { value: { setData: vi.fn(), setDragImage: vi.fn() } },
    ctrlKey: { value: false },
    altKey: { value: false },
  });
  fireEvent(element, event);
  return event.defaultPrevented;
}
const dropLine = () =>
  document.querySelector<HTMLElement>("[data-drop-edge]")?.dataset.dropEdge;

describe("the order of the accounts", () => {
  it("changes by dragging an account onto another one or its folders", async () => {
    const { user, services } = await start();
    const colors = { ...services.uiStore.getState().accountColors };
    const demo = await header(DEMO_EMAIL);
    expect(demo).toHaveAttribute("draggable", "true");
    drag("dragstart", demo);
    // Nowhere to go: itself, and the combined views.
    expect(drag("dragover", demo)).toBe(false);
    expect(
      drag("dragover", screen.getByRole("treeitem", { name: /^All inboxes/ })),
    ).toBe(false);
    expect(dropLine()).toBeUndefined();

    const folder = screen.getByRole("treeitem", { name: /^Deleted Items/ });
    expect(drag("dragover", folder)).toBe(true);
    expect(dropLine()).toBe("after");
    drag("drop", folder);
    expect(emails()).toEqual([WORK_EMAIL, DEMO_EMAIL]);
    expect(dropLine()).toBeUndefined();
    expect(stored()).toEqual([DEMO_WORK_ACCOUNT.id, DEMO_ACCOUNT.id]);
    // Its colour stays with the account.
    expect(services.uiStore.getState().accountColors).toEqual(colors);

    expect(await toast()).toBeInTheDocument();
    await user.keyboard("z");
    expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
    expect(stored()).toEqual([DEMO_ACCOUNT.id, DEMO_WORK_ACCOUNT.id]);

    // Upwards it goes before the other one; letting go elsewhere cancels.
    const work = await header(WORK_EMAIL);
    drag("dragstart", work);
    drag("dragover", await header(DEMO_EMAIL));
    expect(dropLine()).toBe("before");
    drag("dragend", work);
    expect(dropLine()).toBeUndefined();
    expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
  });

  it("changes with Alt and the arrow keys, keeping the focus", async () => {
    const { user } = await start();
    (await header(DEMO_EMAIL)).focus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(emails()).toEqual([WORK_EMAIL, DEMO_EMAIL]);
    expect(await header(DEMO_EMAIL)).toHaveFocus();
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
    expect(await header(DEMO_EMAIL)).toHaveFocus();
  });

  it("changes in the account's menu", async () => {
    const { user } = await start();
    fireEvent.contextMenu(await header(WORK_EMAIL), {
      clientX: 20,
      clientY: 20,
    });
    const menu = await screen.findByRole("menu", {
      name: `Actions for ${WORK_EMAIL}`,
    });
    const entry = (name: string) =>
      within(menu).getByRole("menuitem", { name });
    expect(entry("Move down")).toBeDisabled();
    await user.click(entry("Move up"));
    expect(emails()).toEqual([WORK_EMAIL, DEMO_EMAIL]);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("changes under Accounts, where the focus moves along", async () => {
    const { user } = await start();
    await user.click(screen.getByText("Accounts"));
    const row = (email: string) =>
      within(
        screen
          .getAllByRole("listitem")
          .find((item) => within(item).queryByText(email))!,
      );
    expect(
      row(DEMO_EMAIL).getByRole("button", { name: "Move up" }),
    ).toBeDisabled();
    await user.click(
      row(DEMO_EMAIL).getByRole("button", { name: "Move down" }),
    );
    expect(emails()).toEqual([WORK_EMAIL, DEMO_EMAIL]);
    // It's the last one now: only the way back is left.
    expect(
      row(DEMO_EMAIL).getByRole("button", { name: "Move down" }),
    ).toBeDisabled();
    expect(
      row(DEMO_EMAIL).getByRole("button", { name: "Move up" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(emails()).toEqual([DEMO_EMAIL, WORK_EMAIL]);
  });

  it("applies to the composer's From", async () => {
    const { user, services } = await start();
    act(() => {
      services.registry.setOrder([DEMO_WORK_ACCOUNT.id, DEMO_ACCOUNT.id]);
    });
    await user.keyboard("c");
    // The composer loads on first use.
    const from = await screen.findByRole(
      "combobox",
      { name: "From" },
      { timeout: 5000 },
    );
    const options = within(from)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options.findIndex((text) => text.includes(WORK_EMAIL))).toBeLessThan(
      options.findIndex((text) => text.includes(DEMO_EMAIL)),
    );
  });

  it("isn't offered with one account", async () => {
    const { user } = renderApp();
    const only = await header(DEMO_EMAIL);
    expect(only).toHaveAttribute("draggable", "false");
    fireEvent.contextMenu(only, { clientX: 20, clientY: 20 });
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByText("Accounts"));
    expect(screen.queryByRole("button", { name: "Move down" })).toBeNull();
  });
});
