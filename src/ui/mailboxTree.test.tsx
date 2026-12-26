import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { demoHash, renderApp } from "../test/renderApp";

const tree = () => screen.getByRole("tree");
const item = (name: RegExp) => screen.findByRole("treeitem", { name });

/** Moves the focus with Tab until it's in the tree, a round at most. */
async function tabIntoTree(user: ReturnType<typeof renderApp>["user"]) {
  screen.getByRole("button", { name: "Settings" }).focus();
  for (let presses = 0; presses < 60; presses++) {
    await user.tab();
    if (tree().contains(document.activeElement)) return;
  }
}

describe("the folder tree", () => {
  it("is reached with Tab at the open mailbox, and left with the next one", async () => {
    const { user } = renderApp({ hash: demoHash("receipts") });
    const open = await item(/^Receipts/);
    await tabIntoTree(user);
    expect(open).toHaveFocus();
    await user.tab();
    expect(tree()).not.toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    expect(open).toHaveFocus();
    await user.tab({ shift: true });
    expect(tree()).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("is reached with Tab while the open mailbox isn't shown", async () => {
    const { user } = renderApp({ hash: demoHash("work-clients") });
    await item(/^Clients/);
    // Its parent is collapsed.
    const parent = await item(/^Work/);
    parent.focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.queryByRole("treeitem", { name: /^Clients/ })).toBeNull();
    await tabIntoTree(user);
    const [first] = screen.getAllByRole("treeitem");
    expect(first).toHaveFocus();
    // The arrow keys go on from there.
    await user.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("treeitem")[1]).toHaveFocus();
  });
});
