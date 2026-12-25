import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MailError } from "../core/errors";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { DEMO_WORK_ACCOUNT } from "../providers/fake/module";
import { fakeDesktopPlatform } from "../test/desktopPlatform";
import { renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 20_000 });

type App = ReturnType<typeof renderApp>;

const composer = (name: string) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const question = (name: string | RegExp) =>
  screen.findByRole("alertdialog", { name });
const providerOf = ({ services }: App) =>
  services.registry.list()[0]?.provider as FakeMailProvider;

/** Subjects of the demo's Drafts or Sent. */
async function subjects(app: App, role: "drafts" | "sent"): Promise<string[]> {
  const provider = providerOf(app);
  const mailbox = (await provider.listMailboxes()).find((m) => m.role === role);
  if (!mailbox) throw new Error(`No ${role}`);
  const page = await provider.listMessages({
    mailboxId: mailbox.id,
    limit: 50,
  });
  return page.items.map((message) => message.subject);
}

/** Opens a new mail to Anna with this subject. */
async function write({ user }: App, subject: string) {
  await screen.findByRole("option", { name: /Welcome to the demo/ });
  await user.keyboard("c");
  await composer("New message");
  await user.type(
    screen.getByRole("combobox", { name: "To" }),
    "anna@example.org,",
  );
  await user.type(screen.getByRole("textbox", { name: "Subject" }), subject);
}

async function writeAndSend(app: App, subject: string) {
  await write(app, subject);
  await app.user.keyboard("{Control>}{Enter}{/Control}");
  await screen.findByText(new RegExp(`Sending “${subject}” in 30 s`));
}

describe("mail that can't be sent", () => {
  it("stays in the bar with the reason until it goes out, leaving no second draft", async () => {
    const app = renderApp();
    const { user } = app;
    const send = vi
      .spyOn(providerOf(app), "sendDraft")
      .mockRejectedValueOnce(new MailError("network", "No connection."));
    await writeAndSend(app, "Offer");
    await user.click(screen.getByRole("button", { name: "Send now" }));
    const bar = await screen.findByRole("alert");
    expect(bar).toHaveTextContent(/“Offer” wasn’t sent/);
    expect(send).toHaveBeenCalledTimes(1);

    // It isn't in its undo period: z has nothing to do with it.
    await user.keyboard("z");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(within(bar).getByRole("button", { name: "Try again" }));
    await toastText("Message sent");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await subjects(app, "sent")).toContain("Offer");
    expect(await subjects(app, "drafts")).not.toContain("Offer");
  });

  it("opens in the composer again, also while another mail is open there", async () => {
    const app = renderApp();
    const { user } = app;
    vi.spyOn(providerOf(app), "sendDraft").mockRejectedValueOnce(
      new MailError("network", "No connection."),
    );
    await writeAndSend(app, "Offer");
    await user.click(screen.getByRole("button", { name: "Send now" }));
    await screen.findByRole("alert");

    await write(app, "Something else");
    await user.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "Open" }),
    );
    expect(await composer("Offer")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // The other mail is kept as a draft.
    await waitFor(async () => {
      expect(await subjects(app, "drafts")).toContain("Something else");
    });
  });

  it("says when a mail went out without a copy in Sent", async () => {
    const app = renderApp();
    const provider = providerOf(app);
    vi.spyOn(provider, "sendDraft").mockImplementationOnce(({ id }) =>
      Promise.resolve({
        messageId: id as never,
        copyFailed: new MailError("provider", "Quota exceeded"),
      }),
    );
    await writeAndSend(app, "Offer");
    await app.user.click(screen.getByRole("button", { name: "Send now" }));
    await toastText(/^Message sent, but there’s no copy in Sent/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("quitting the desktop app", () => {
  function setup(update: unknown = null) {
    const desktop = fakeDesktopPlatform();
    const controls = desktop.platform.desktop;
    controls.checkForUpdate.mockResolvedValue(update as never);
    const app = renderApp({ platform: desktop.platform });
    return { app, desktop, controls };
  }

  it("asks about a waiting mail, whether quit from the app or the tray", async () => {
    const { app, desktop, controls } = setup();
    await writeAndSend(app, "Offer");
    expect(controls.setUnsent).toHaveBeenLastCalledWith(true);

    await app.user.keyboard("{Control>}q{/Control}");
    let dialog = await question("“Offer” hasn’t been sent yet");
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toHaveFocus();
    await app.user.keyboard("{Enter}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(controls.quit).not.toHaveBeenCalled();
    expect(screen.getByText(/Sending “Offer” in/)).toBeInTheDocument();

    act(() => {
      desktop.requestQuit();
    });
    dialog = await question("“Offer” hasn’t been sent yet");
    await app.user.click(
      within(dialog).getByRole("button", { name: "Send now and quit" }),
    );
    await waitFor(() => {
      expect(controls.quit).toHaveBeenCalledTimes(1);
    });
    expect(await subjects(app, "sent")).toContain("Offer");
    expect(controls.setUnsent).toHaveBeenLastCalledWith(false);
  });

  it("keeps the mail as a draft", async () => {
    const { app, controls } = setup();
    await writeAndSend(app, "Offer");
    await app.user.keyboard("{Control>}q{/Control}");
    const dialog = await question("“Offer” hasn’t been sent yet");
    await app.user.click(
      within(dialog).getByRole("button", { name: "Keep as draft and quit" }),
    );
    await waitFor(() => {
      expect(controls.quit).toHaveBeenCalledTimes(1);
    });
    expect(await subjects(app, "drafts")).toContain("Offer");
    expect(await subjects(app, "sent")).not.toContain("Offer");
  });

  it("stays open when sending fails, and says why", async () => {
    const { app, controls } = setup();
    vi.spyOn(providerOf(app), "sendDraft").mockRejectedValueOnce(
      new MailError("network", "No connection."),
    );
    await writeAndSend(app, "Offer");
    await app.user.keyboard("{Control>}q{/Control}");
    const dialog = await question("“Offer” hasn’t been sent yet");
    await app.user.click(
      within(dialog).getByRole("button", { name: "Send now and quit" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /“Offer” wasn’t sent/,
    );
    expect(controls.quit).not.toHaveBeenCalled();
  });

  it("saves unsaved text without asking, and asks if that fails", async () => {
    const { app, desktop, controls } = setup();
    const save = vi
      .spyOn(providerOf(app), "saveDraft")
      .mockRejectedValue(new MailError("network", "No connection."));
    await write(app, "Half done");
    act(() => {
      desktop.requestQuit();
    });
    const dialog = await question("Your draft couldn’t be saved");
    await app.user.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(controls.quit).not.toHaveBeenCalled();

    save.mockRestore();
    act(() => {
      desktop.requestQuit();
    });
    await waitFor(() => {
      expect(controls.quit).toHaveBeenCalledTimes(1);
    });
    expect(await subjects(app, "drafts")).toContain("Half done");
  });

  it("asks before restarting for an update", async () => {
    const installed = vi.fn();
    const { app } = setup({
      version: "0.2.0",
      install: async (ready: () => Promise<boolean>) => {
        const ok = await ready();
        installed(ok);
        return ok;
      },
    });
    await writeAndSend(app, "Offer");
    const install = await screen.findByRole("button", {
      name: "Install and restart",
    });
    await app.user.click(install);
    await app.user.click(
      within(await question("“Offer” hasn’t been sent yet")).getByRole(
        "button",
        { name: "Cancel" },
      ),
    );
    await waitFor(() => {
      expect(installed).toHaveBeenLastCalledWith(false);
    });

    await app.user.click(
      await screen.findByRole("button", { name: "Install and restart" }),
    );
    await app.user.click(
      within(await question("“Offer” hasn’t been sent yet")).getByRole(
        "button",
        { name: "Keep as draft and restart" },
      ),
    );
    await waitFor(() => {
      expect(installed).toHaveBeenLastCalledWith(true);
    });
    expect(await subjects(app, "drafts")).toContain("Offer");
  });

  it("puts a mail back onto Outlook's queue that was being edited", async () => {
    const desktop = fakeDesktopPlatform();
    const controls = desktop.platform.desktop;
    const { user, services } = renderApp({
      platform: desktop.platform,
      workAccount: true,
    });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    const provider = services.registry.get(DEMO_WORK_ACCOUNT.id)
      ?.provider as FakeMailProvider;
    const draft = {
      to: [{ address: "anna@example.org" }],
      cc: [],
      bcc: [],
      subject: "Planned",
      html: "<p>Hi</p>",
      text: "Hi",
      attachments: [],
    };
    const saved = await provider.saveDraft(draft);
    await provider.scheduleDraft(
      { ...draft, id: saved.id },
      { sendAt: new Date(Date.now() + 60 * 60_000), by: "me" },
    );
    const scheduled = async () => {
      const mailbox = (await provider.listMailboxes()).find(
        (m) => m.role === "scheduled",
      );
      if (!mailbox) return [];
      const page = await provider.listMessages({
        mailboxId: mailbox.id,
        limit: 10,
      });
      return page.items.map((item) => ({ ...item, mailbox: mailbox.id }));
    };
    const [item] = await scheduled();
    await act(() => services.queryClient.invalidateQueries());
    act(() => {
      if (item)
        services.router.navigate({
          accountId: DEMO_WORK_ACCOUNT.id,
          mailboxId: item.mailbox,
          messageId: item.id,
        });
    });
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await composer("Planned");
    expect(await scheduled()).toEqual([]);

    // Not possible right now: asks, and stays.
    const schedule = vi
      .spyOn(provider, "scheduleDraft")
      .mockRejectedValueOnce(new MailError("network", "No connection."));
    act(() => {
      desktop.requestQuit();
    });
    const dialog = await question("“Planned” isn’t scheduled any more");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(controls.quit).not.toHaveBeenCalled();
    schedule.mockRestore();

    act(() => {
      desktop.requestQuit();
    });
    await waitFor(() => {
      expect(controls.quit).toHaveBeenCalledTimes(1);
    });
    expect((await scheduled()).map((entry) => entry.subject)).toEqual([
      "Planned",
    ]);
  });
});
