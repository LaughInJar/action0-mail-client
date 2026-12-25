import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MailError } from "../core/errors";
import { asMessageId, type AccountId } from "../core/ids";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { DEMO_MAILBOX } from "../providers/fake/demoData";
import { DEMO_ACCOUNT, DEMO_WORK_ACCOUNT } from "../providers/fake/module";
import { deviceIdOf } from "../state/device";
import { demoHash, renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

type Services = ReturnType<typeof renderApp>["services"];
type User = ReturnType<typeof renderApp>["user"];

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
const dialog = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const tree = () => screen.getByRole("tree", { name: "Accounts and mailboxes" });
const scheduledItem = () =>
  within(tree()).queryByRole("treeitem", { name: /^Scheduled/ });

const HOUR = 60 * 60_000;

/** Schedules a new mail in an account straight at its provider (as another device might). */
async function scheduled(
  services: Services,
  title: string,
  sendAt: number,
  {
    accountId = DEMO_ACCOUNT.id,
    by = "elsewhere",
  }: { accountId?: AccountId; by?: string } = {},
) {
  const provider = services.registry.get(accountId)?.provider;
  if (!provider) throw new Error("No such account");
  const draft = {
    to: [{ name: "Anna Berger", address: "anna@example.org" }],
    cc: [],
    bcc: [],
    subject: title,
    html: "<p>Hi</p>",
    text: "Hi",
    attachments: [],
  };
  await act(async () => {
    const { id } = await provider.saveDraft(draft);
    await provider.scheduleDraft(
      { ...draft, id },
      { sendAt: new Date(sendAt), by },
    );
    await services.queryClient.invalidateQueries();
  });
}

/** Opens an account's scheduled mail in the reader through the URL. */
async function goToScheduled(
  services: Services,
  accountId: AccountId,
  title: string,
) {
  const provider = providerOf(services, accountId);
  const mailbox = (await provider.listMailboxes()).find(
    (m) => m.role === "scheduled",
  );
  if (!mailbox) throw new Error("No Scheduled");
  const { items } = await provider.listMessages({
    mailboxId: mailbox.id,
    limit: 50,
  });
  const message = items.find((item) => item.subject === title);
  if (!message) throw new Error(`No ${title}`);
  act(() => {
    services.router.navigate({
      accountId,
      mailboxId: mailbox.id,
      messageId: message.id,
    });
  });
  await subject(title);
}

async function openScheduled(user: User, title: string) {
  const item = await waitFor(() => {
    const found = scheduledItem();
    if (!found) throw new Error("No Scheduled yet");
    return found;
  });
  await user.click(item);
  await user.click(
    await screen.findByRole("option", { name: new RegExp(title) }),
  );
  return subject(title);
}

describe("Send later", () => {
  it("schedules a reply from Send's menu, and Undo brings it back", async () => {
    const { user } = renderApp({ hash: demoHash("inbox", "trip-1") });
    await subject("Trip to Lake Como");
    expect(scheduledItem()).toBeNull();
    await user.keyboard("r");
    const composer = await dialog("Re: Trip to Lake Como");
    await user.click(
      within(composer).getByRole("button", { name: /^More send options/ }),
    );
    const menu = await screen.findByRole("menu", { name: "Send later" });
    await user.click(
      within(menu).getByRole("menuitem", { name: /^Tomorrow morning/ }),
    );
    const toast = await toastText(/^Scheduled for /);
    expect(screen.queryByRole("dialog", { name: /Re: Trip/ })).toBeNull();
    await waitFor(() => {
      expect(scheduledItem()).toHaveTextContent(/1 scheduled/);
    });

    await user.click(
      within(toast.parentElement!).getByRole("button", { name: /Undo/ }),
    );
    await dialog("Re: Trip to Lake Como");
    await waitFor(() => {
      expect(scheduledItem()).toBeNull();
    });
  });

  it("shows a scheduled mail's time and takes it back into Drafts, undoably", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    await scheduled(services, "See you Monday", Date.now() + 24 * HOUR);
    await openScheduled(user, "See you Monday");
    expect(
      screen.getByText(/^This mail goes out /, { selector: "span" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/action0 sends it if it’s running then/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel send" }));
    const toast = await toastText("Back in Drafts");
    await waitFor(() => {
      expect(scheduledItem()).toBeNull();
    });
    await user.click(
      within(toast.parentElement!).getByRole("button", { name: /Undo/ }),
    );
    await waitFor(() => {
      expect(scheduledItem()).toHaveTextContent(/1 scheduled/);
    });
  });

  it("changes the time, edits it still scheduled, and sends it now", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    act(() => {
      services.uiStore.getState().updateSettings({ undoSendSeconds: 0 });
    });
    await scheduled(services, "Report", Date.now() + 24 * HOUR);
    await openScheduled(user, "Report");

    await user.click(screen.getByRole("button", { name: "Change time" }));
    const menu = await screen.findByRole("menu", { name: "Send later" });
    await user.click(
      within(menu).getByRole("menuitem", { name: /^Tomorrow afternoon/ }),
    );
    await toastText(/^Rescheduled for /);

    await user.click(await screen.findByRole("option", { name: /Report/ }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const composer = await dialog("Report");
    expect(within(composer).getByText(/^Scheduled for /)).toBeInTheDocument();
    expect(
      within(composer).getByRole("button", { name: /^Schedule/ }),
    ).toBeInTheDocument();
    await user.click(
      within(composer).getByRole("button", { name: /^Close \(Esc/ }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Report" })).toBeNull();
    });

    await user.click(await screen.findByRole("option", { name: /Report/ }));
    await user.click(await screen.findByRole("button", { name: "Send now" }));
    await toastText("Message sent");
    await waitFor(() => {
      expect(scheduledItem()).toBeNull();
    });
  });

  it("sends what's due, and asks about mail more than 30 minutes late", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const me = deviceIdOf(services.uiStore);
    await scheduled(services, "Due now", Date.now() - 60_000, { by: me });
    await toastText("Sent your scheduled mail “Due now”");

    await scheduled(services, "Too late", Date.now() - HOUR);
    const bar = await screen.findByText(
      /^1 scheduled mail wasn’t sent \(/,
      {},
      { timeout: 5000 },
    );
    // It stays scheduled until then.
    expect(scheduledItem()).toHaveTextContent(/1 scheduled/);
    await user.click(
      within(bar.parentElement!).getByRole("button", { name: "Send now" }),
    );
    await toastText("Sent your scheduled mail “Too late”");
    expect(screen.queryByText(/scheduled mail wasn’t sent/)).toBeNull();
  });

  it("says when the server holds it, and lists every account's in All accounts", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    await scheduled(services, "Later at home", Date.now() + 2 * HOUR);
    await scheduled(services, "Sooner at work", Date.now() + HOUR, {
      accountId: DEMO_WORK_ACCOUNT.id,
    });
    const combined = await waitFor(() => {
      const item = within(tree()).getAllByRole("treeitem", {
        name: /^Scheduled/,
      })[0];
      if (!item) throw new Error("not yet");
      return item;
    });
    expect(combined).toHaveTextContent(/2/);
    await user.click(combined);
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("option")
          .map((option) => /Sooner|Later/.exec(option.textContent)?.[0]),
      ).toEqual(["Sooner", "Later"]);
    });
    await user.click(screen.getByRole("option", { name: /Sooner at work/ }));
    await subject("Sooner at work");
    expect(
      screen.getByText("Outlook sends it, even with action0 closed."),
    ).toBeInTheDocument();
  });

  it("offers a scheduled mail's actions in the command palette", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    await scheduled(services, "Plans", Date.now() + 24 * HOUR);
    await openScheduled(user, "Plans");
    await user.keyboard("{Control>}k{/Control}");
    const palette = await dialog("Command palette");
    await user.keyboard("scheduled");
    expect(
      within(palette).getByRole("option", {
        name: /Send the scheduled mail now/,
      }),
    ).toBeInTheDocument();
    expect(
      within(palette).getByRole("option", {
        name: /Cancel the scheduled send/,
      }),
    ).toBeInTheDocument();
  });
});

const MINUTE = 60_000;

/** Moves the clock and lets the app look at it, as after a while. */
function pass(ms: number) {
  const now = Date.now() + ms;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

const providerOf = (services: Services, accountId: AccountId) =>
  services.registry.get(accountId)?.provider as FakeMailProvider;

/** What the provider has scheduled, and its drafts, by subject. */
async function kept(services: Services, accountId = DEMO_ACCOUNT.id) {
  const provider = providerOf(services, accountId);
  const mailboxes = await provider.listMailboxes();
  const subjects = async (role: "scheduled" | "drafts" | "sent") => {
    const mailbox = mailboxes.find((m) => m.role === role);
    if (!mailbox) return [];
    const { items } = await provider.listMessages({
      mailboxId: mailbox.id,
      limit: 50,
    });
    return items.map((item) => item.subject);
  };
  return {
    scheduled: await subjects("scheduled"),
    drafts: await subjects("drafts"),
    sent: await subjects("sent"),
  };
}

describe("a scheduled mail whose time comes while it's being edited", () => {
  const passed = () => screen.queryByText(/^The send time \(.+\) has passed/);
  const question = () =>
    screen.findByRole("alertdialog", { name: "The send time has passed" });
  const choose = async (user: User, name: string | RegExp) => {
    await user.click(within(await question()).getByRole("button", { name }));
  };

  async function editing(options: Parameters<typeof renderApp>[0] = {}) {
    const app = renderApp(options);
    await subject("Welcome to the demo");
    act(() => {
      app.services.uiStore.getState().updateSettings({ undoSendSeconds: 0 });
    });
    await scheduled(app.services, "Report", Date.now() + HOUR);
    await openScheduled(app.user, "Report");
    await app.user.click(screen.getByRole("button", { name: "Edit" }));
    const composer = await dialog("Report");
    return { ...app, composer };
  }

  it("becomes a draft a minute before, so nobody sends it half finished", async () => {
    const { user, services, composer } = await editing();
    pass(HOUR - 2 * MINUTE);
    expect(passed()).toBeNull();
    pass(1.5 * MINUTE);
    expect(passed()).toBeInTheDocument();
    expect(
      within(composer).getByRole("button", { name: /^Send/ }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(scheduledItem()).toBeNull();
    });
    // Also where other action0s look: its time is off the draft.
    await waitFor(async () => {
      expect((await kept(services)).scheduled).toEqual([]);
    });
    expect((await kept(services)).drafts).toContain("Report");

    // Closing asks; the answer nobody gives by accident is to go on.
    await user.click(
      within(composer).getByRole("button", { name: /^Close \(Esc/ }),
    );
    expect(
      within(await question()).getByRole("button", { name: "Keep writing" }),
    ).toHaveFocus();
    await choose(user, "Keep writing");
    expect(screen.getByRole("dialog", { name: "Report" })).toBeInTheDocument();

    act(() => {
      composer.focus();
    });
    await user.keyboard("{Escape}");
    await choose(user, "Keep as draft");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Report" })).toBeNull();
    });
    pass(5 * MINUTE);
    const { drafts, sent } = await kept(services);
    expect(drafts).toContain("Report");
    expect(sent).not.toContain("Report");
  });

  it("goes out at once, or at a new time, if that's the answer", async () => {
    const { user, services, composer } = await editing();
    pass(HOUR);
    await user.click(
      within(composer).getByRole("button", { name: /^Close \(Esc/ }),
    );
    await choose(user, "Pick a new time…");
    const menu = await screen.findByRole("menu", { name: "Send later" });
    await user.click(
      within(menu).getByRole("menuitem", { name: /^Tomorrow afternoon/ }),
    );
    await toastText(/^Scheduled for /);
    expect((await kept(services)).scheduled).toEqual(["Report"]);

    await user.click(await screen.findByRole("option", { name: /Report/ }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const again = await dialog("Report");
    expect(passed()).toBeNull();
    pass(3 * 24 * HOUR);
    await user.click(
      within(again).getByRole("button", { name: /^Close \(Esc/ }),
    );
    await choose(user, "Send now");
    await toastText("Message sent");
    expect((await kept(services)).sent).toContain("Report");
  });

  it("asks on phones too, when Back would close it", async () => {
    const { user, services } = renderApp({
      hash: demoHash("inbox"),
      viewport: "narrow",
    });
    const { router } = services;
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    await scheduled(services, "Report", Date.now() + HOUR);
    await goToScheduled(services, DEMO_ACCOUNT.id, "Report");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await dialog("Report");
    await waitFor(() => {
      expect(router.getRoute()?.compose).toBeDefined();
    });
    pass(HOUR);
    act(() => {
      router.back();
    });
    await choose(user, "Keep writing");
    expect(screen.getByRole("dialog", { name: "Report" })).toBeInTheDocument();
    await waitFor(() => {
      expect(router.getRoute()?.compose).toBeDefined();
    });
    act(() => {
      router.back();
    });
    await choose(user, "Keep as draft");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Report" })).toBeNull();
    });
    expect(router.getRoute()?.compose).toBeUndefined();
  });

  it("goes back onto Outlook's queue when another mail takes its place", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    const work = DEMO_WORK_ACCOUNT.id;
    await scheduled(services, "At work", Date.now() + HOUR, {
      accountId: work,
    });
    await goToScheduled(services, work, "At work");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await dialog("At work");
    expect((await kept(services, work)).scheduled).toEqual([]);
    // Leaving the page now would lose the schedule, so it asks.
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    act(() => {
      services.router.navigate({
        accountId: DEMO_ACCOUNT.id,
        mailboxId: DEMO_MAILBOX.inbox,
        messageId: asMessageId("welcome"),
      });
    });
    await subject("Welcome to the demo");
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await user.keyboard("r");
    await dialog(/^Re: Welcome/);
    await toastText(/^Scheduled for /);
    expect((await kept(services, work)).scheduled).toEqual(["At work"]);
  });
});

describe("sending scheduled mail that doesn't work at once", () => {
  const offline = () => new MailError("network", "No connection.");
  /** Lets the background sender see the list again. */
  const due = (services: Services, title: string) =>
    scheduled(services, title, Date.now() - MINUTE, {
      by: deviceIdOf(services.uiStore),
    });

  it("tries again a minute later, and says so only once", async () => {
    const { services } = renderApp();
    await subject("Welcome to the demo");
    const send = vi
      .spyOn(providerOf(services, DEMO_ACCOUNT.id), "sendDraft")
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline());
    await due(services, "Report");
    await toastText(
      /^Couldn’t send the scheduled mail: You seem to be offline.+ action0 tries again\.$/,
    );
    act(() => {
      services.uiStore
        .getState()
        .dismissToast(services.uiStore.getState().toast?.id ?? 0);
    });
    pass(30_000);
    expect(send).toHaveBeenCalledTimes(1);
    pass(MINUTE);
    await waitFor(() => {
      expect(send).toHaveBeenCalledTimes(2);
    });
    expect(services.uiStore.getState().toast).toBeNull();
    pass(3 * MINUTE);
    await toastText("Sent your scheduled mail “Report”");
    expect((await kept(services)).sent).toContain("Report");
  });

  it("shows a refused mail right away, with the reason", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const send = vi
      .spyOn(providerOf(services, DEMO_ACCOUNT.id), "sendDraft")
      .mockRejectedValue(
        new MailError("provider", "No such user.", {
          reason: "mailRejected",
          params: { detail: "No such user." },
        }),
      );
    await due(services, "Report");
    const bar = await screen.findByText(
      /^1 scheduled mail wasn’t sent \(.+\): The mail server refused the mail: No such user\./,
    );
    pass(10 * MINUTE);
    expect(send).toHaveBeenCalledTimes(1);
    // Trying by hand always says how it went, and the bar comes back.
    await user.click(
      within(bar.parentElement!).getByRole("button", { name: "Send now" }),
    );
    await waitFor(() => {
      expect(send).toHaveBeenCalledTimes(2);
    });
    expect(
      await screen.findByText(/^1 scheduled mail wasn’t sent/),
    ).toBeInTheDocument();
  });

  it("never sends a mail again that may be out already", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const send = vi
      .spyOn(providerOf(services, DEMO_ACCOUNT.id), "sendDraft")
      .mockRejectedValue(
        new MailError("network", "Lost", { reason: "sendUnconfirmed" }),
      );
    await due(services, "Report");
    const bar = await screen.findByText(
      /^Your scheduled mail “Report” may have been sent/,
    );
    await waitFor(async () => {
      expect((await kept(services)).scheduled).toEqual([]);
    });
    expect((await kept(services)).drafts).toContain("Report");
    pass(10 * MINUTE);
    expect(send).toHaveBeenCalledTimes(1);
    await user.click(
      within(bar.parentElement!).getByRole("button", { name: "OK" }),
    );
    expect(screen.queryByText(/may have been sent/)).toBeNull();
  });

  it("says when changing Outlook's time left the mail unscheduled", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    const work = DEMO_WORK_ACCOUNT.id;
    await scheduled(services, "At work", Date.now() + HOUR, {
      accountId: work,
    });
    await goToScheduled(services, work, "At work");
    vi.spyOn(providerOf(services, work), "scheduleDraft").mockRejectedValue(
      offline(),
    );
    await user.click(screen.getByRole("button", { name: "Change time" }));
    const menu = await screen.findByRole("menu", { name: "Send later" });
    await user.click(
      within(menu).getByRole("menuitem", { name: /^Tomorrow afternoon/ }),
    );
    const toast = await toastText(
      "“At work” isn’t scheduled any more. It’s in Drafts.",
    );
    await user.click(
      within(toast.parentElement!).getByRole("button", { name: "Open" }),
    );
    await dialog("At work");
  });
});
