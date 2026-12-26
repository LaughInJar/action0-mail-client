import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as AttachmentListModule from "../reader/AttachmentList";
import { demoHash, renderApp } from "../../test/renderApp";
import { DEMO_MAILBOX } from "../../providers/fake/demoData";

vi.setConfig({ testTimeout: 15_000 });

/** What should break when it renders. */
const broken = vi.hoisted(() => ({ part: "" }));

vi.mock("../reader/AttachmentList", async (original) => {
  const module = await original<typeof AttachmentListModule>();
  return {
    ...module,
    AttachmentList: (props: Parameters<typeof module.AttachmentList>[0]) => {
      if (broken.part === props.message.id) throw new Error("bad mail");
      return module.AttachmentList(props);
    },
  };
});
vi.mock("../help/ShortcutHelp", () => ({
  ShortcutHelp: () => {
    if (broken.part === "app") throw new Error("bad state");
    return null;
  },
}));
vi.mock("../contacts/ContactsApp", () => ({
  ContactsApp: () => {
    throw new Error("Failed to fetch dynamically imported module");
  },
}));
vi.mock("../settings/SettingsDialog", () => ({
  SettingsDialog: () => {
    throw new Error("Failed to fetch dynamically imported module");
  },
}));

beforeEach(() => {
  broken.part = "";
  // React reports every caught error.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });

describe("a part of the app that fails", () => {
  it("leaves the rest usable: another mail opens", async () => {
    broken.part = "invoice";
    const { user } = renderApp({
      hash: demoHash(DEMO_MAILBOX.inbox, "invoice"),
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "This part of action0 couldn’t be shown. Reloading usually helps.",
    );
    expect(alert).toHaveTextContent("Reason: bad mail");
    await user.click(
      screen.getByRole("option", { name: /Welcome to the demo/ }),
    );
    expect(await subject("Welcome to the demo")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leads back to the mail from the contacts", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await user.click(
      await screen.findByRole("button", { name: "Back to the mail" }),
    );
    expect(await subject("Welcome to the demo")).toBeInTheDocument();
  });

  it("can be closed when it's a dialog, and saves a draft before reloading", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await screen.findByRole(
      "dialog",
      { name: "New message" },
      { timeout: 5000 },
    );
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Plan");

    act(() => {
      services.router.openSettings();
    });
    let alert = await screen.findByRole("alert", undefined, { timeout: 5000 });
    await user.click(within(alert).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    act(() => {
      services.router.openSettings();
    });
    alert = await screen.findByRole("alert");
    // jsdom can't reload; what comes before it counts.
    await user.click(within(alert).getByRole("button", { name: "Reload" }));
    const drafts = await services.registry
      .list()[0]
      ?.provider.listMessages({ mailboxId: DEMO_MAILBOX.drafts, limit: 10 });
    expect(drafts?.items.map((message) => message.subject)).toContain("Plan");
  });

  it("isn't a blank page when everything fails", async () => {
    broken.part = "app";
    const hash = demoHash(DEMO_MAILBOX.inbox, "invoice");
    const { user } = renderApp({ hash });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Something went wrong in action0.");
    expect(alert).toHaveTextContent("Reason: bad state");
    await user.click(within(alert).getByRole("button", { name: "Reload" }));
    expect(window.location.hash).toBe(hash);
    // The open mail itself may be what fails.
    await user.click(
      within(alert).getByRole("button", { name: "Start from the beginning" }),
    );
    await waitFor(() => {
      expect(window.location.hash).toBe("");
    });
  });
});
