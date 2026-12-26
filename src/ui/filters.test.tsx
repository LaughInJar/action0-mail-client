import type { Editor } from "@tiptap/react";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MailError } from "../core/errors";
import { NO_ACTIONS, NO_CONDITIONS } from "../core/filters";
import { queryKeys } from "../data/keys";
import type { FakeFilterProvider } from "../providers/fake/FakeFilterProvider";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { fakeImapBridge } from "../test/imapBridge";
import { demoHash, renderApp } from "../test/renderApp";
import { fakeSieveBridge } from "../test/sieveBridge";

vi.setConfig({ testTimeout: 15_000 });

type User = ReturnType<typeof renderApp>["user"];
type Services = ReturnType<typeof renderApp>["services"];

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const dialog = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const undoToast = (user: User) =>
  user.click(
    within(
      screen.getByText(/./, { selector: "div[aria-live] span" }).parentElement!,
    ).getByRole("button", { name: /Undo/ }),
  );

/** Settings → Filters. */
async function openFilters(user: User) {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  const settings = await dialog("Settings");
  return within(settings).getByRole("region", { name: "Filters" });
}

/** The filter rows, as their text. */
const rows = (section: HTMLElement) =>
  within(section)
    .queryAllByRole("listitem")
    .map((row) => row.textContent);

const demoFilters = (services: Services) =>
  services.registry.list()[0]?.filters as FakeFilterProvider;
const demoMail = (services: Services) =>
  services.registry.list()[0]?.provider as FakeMailProvider;
const workAccount = (services: Services) => {
  const handle = services.registry
    .list()
    .find(({ account }) => account.email === "demo@work.example");
  if (!handle) throw new Error("no work account");
  return handle;
};
const chooseWork = (user: User, section: HTMLElement) =>
  user.selectOptions(
    within(section).getByRole("combobox", { name: "Account" }),
    "demo@work.example",
  );

describe("filters in Settings", () => {
  it("lists the account's filters and creates one, undoably", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    const section = await openFilters(user);
    await waitFor(() => {
      expect(rows(section)).toEqual([
        "From billing@shop.example → : skip the Inbox, label Receipts",
        "From news@hiking-club.example or digest@news.example → : mark as read, and more",
      ]);
    });

    await user.click(
      within(section).getByRole("button", { name: "New filter" }),
    );
    const editor = await dialog("New filter");
    // Gmail's words: no names, labels, Skip the Inbox.
    expect(within(editor).queryByLabelText("Name")).not.toBeInTheDocument();
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(within(editor).getByRole("alert")).toHaveTextContent(
      "Add at least one condition.",
    );
    await user.type(
      within(editor).getByLabelText("Subject"),
      "Weekly report, status",
    );
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    expect(within(editor).getByRole("alert")).toHaveTextContent(
      "Choose what the filter does.",
    );
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "Add a label…" }),
      "Work",
    );
    await user.click(within(editor).getByLabelText("Mark as read"));
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Filter created");
    expect(screen.queryByRole("dialog", { name: "New filter" })).toBeNull();
    await waitFor(() => {
      expect(rows(section)).toContain(
        "Subject “Weekly report” or “status” → : label Work, mark as read",
      );
    });

    await undoToast(user);
    await waitFor(() => {
      expect(rows(section)).toHaveLength(2);
    });
  });

  it("deletes undoably, but asks for filters with settings it doesn't show", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    const section = await openFilters(user);
    const first = (await within(section).findAllByRole("listitem"))[0];
    if (!first) throw new Error("no filter");
    await user.click(within(first).getByRole("button", { name: "Delete" }));
    await toastText("Filter deleted");
    await waitFor(() => {
      expect(rows(section)).toHaveLength(1);
    });
    await undoToast(user);
    await waitFor(() => {
      expect(rows(section)).toHaveLength(2);
    });

    const hiking = within(section)
      .getAllByRole("listitem")
      .find((row) => row.textContent.includes("hiking"));
    if (!hiking) throw new Error("no hiking filter");
    await user.click(within(hiking).getByRole("button", { name: "Delete" }));
    const question = await screen.findByRole("alertdialog", {
      name: "Delete this filter?",
    });
    await user.click(within(question).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(rows(section).join()).not.toContain("hiking");
    });
  });

  it("asks before Back or Escape throw changes away", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    const section = await openFilters(user);
    await user.click(
      await within(section).findByRole("button", { name: "New filter" }),
    );
    const editor = await dialog("New filter");
    expect(window.location.hash).toContain("settings=filter");
    await user.type(within(editor).getByLabelText("From"), "boss@example.com");

    act(() => {
      window.history.back();
    });
    const question = await screen.findByRole("alertdialog", {
      name: "Discard changes?",
    });
    await user.click(
      within(question).getByRole("button", { name: "Keep editing" }),
    );
    expect(
      within(await dialog("New filter")).getByLabelText("From"),
    ).toHaveValue("boss@example.com");

    await user.keyboard("{Escape}");
    await user.click(
      within(
        await screen.findByRole("alertdialog", { name: "Discard changes?" }),
      ).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New filter" })).toBeNull();
    });
    // Settings stays open.
    expect(
      screen.getByRole("dialog", { name: "Settings" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.hash).not.toContain("settings=filter");
    });
  });

  it("are read-only without Gmail's settings permission", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    demoFilters(services).readOnly = true;
    const section = await openFilters(user);
    expect(
      await within(section).findByText(/Gmail settings can only be read/),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole("button", { name: "Allow editing" }),
    ).toBeInTheDocument();
    expect(
      within(section).queryByRole("button", { name: "New filter" }),
    ).toBeNull();
    expect(
      within(section).queryByRole("button", { name: "Delete" }),
    ).toBeNull();
  });

  it("switches and reorders Outlook rules, undoably", async () => {
    const { user } = renderApp({ workAccount: true });
    await subject("Welcome to the demo");
    const section = await openFilters(user);
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "Account" }),
      "demo@work.example",
    );
    await waitFor(() => {
      expect(
        rows(section).map((row) => row.split(/From|To|Subject/)[0]),
      ).toEqual(["Website notifications", "Team mail"]);
    });

    await user.click(
      within(section).getByRole("switch", { name: /^On: Team mail/ }),
    );
    await toastText("Filter switched on");
    expect(
      within(section).getByRole("switch", { name: /^On: Team mail/ }),
    ).toBeChecked();

    const website = within(section).getAllByRole("listitem")[0];
    if (!website) throw new Error("no rule");
    await user.click(
      within(website).getByRole("button", { name: "Move down" }),
    );
    await toastText("Filter moved");
    await waitFor(() => {
      expect(rows(section)[0]).toMatch(/^Team mail/);
    });
    await undoToast(user);
    await waitFor(() => {
      expect(rows(section)[0]).toMatch(/^Website notifications/);
    });

    // Rules have names and folders.
    await user.click(
      within(section).getAllByRole("button", {
        name: "Edit",
      })[1]!,
    );
    const editor = await dialog("Edit rule");
    expect(within(editor).getByLabelText("Name")).toHaveValue("Team mail");
    expect(within(editor).getByLabelText("Move to folder")).toBeInTheDocument();
    expect(within(editor).queryByLabelText("Star it")).toBeNull();
  });
});

describe("a filter's conditions", () => {
  it("keep a comma that belongs to a value", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await subject("Welcome to the demo");
    const filters = workAccount(services).filters as FakeFilterProvider;
    await filters.create({
      name: "Greetings",
      enabled: true,
      conditions: { ...NO_CONDITIONS, subject: ["Hello, world"] },
      actions: { ...NO_ACTIONS, trash: true },
    });
    const section = await openFilters(user);
    await chooseWork(user, section);
    const edit = async () => {
      await within(section).findByText(/Greetings/);
      await user.click(
        within(section).getAllByRole("button", { name: "Edit" }).at(-1)!,
      );
      return dialog("Edit rule");
    };
    const conditions = async () =>
      (await filters.load()).filters.at(-1)?.conditions;

    // Only its name changes.
    let editor = await edit();
    expect(within(editor).getByLabelText("Subject")).toHaveValue(
      '"Hello, world"',
    );
    await user.type(within(editor).getByLabelText("Name"), " mail");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Filter saved");
    expect((await conditions())?.subject).toEqual(["Hello, world"]);

    // And with another value next to it.
    editor = await edit();
    await user.type(within(editor).getByLabelText("Subject"), ", hi there");
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(async () => {
      expect((await conditions())?.subject).toEqual([
        "Hello, world",
        "hi there",
      ]);
    });
  });
});

describe("Also apply", () => {
  /** "Filter mail like this" for the invoice, with "Star it" and Also apply ticked. */
  async function starLikeThis(user: User) {
    await subject("Your invoice 2026-1043");
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(
      within(screen.getByRole("menu", { name: "More actions" })).getByRole(
        "menuitem",
        { name: "Filter mail like this" },
      ),
    );
    const editor = await dialog("New filter");
    await user.click(within(editor).getByLabelText("Star it"));
    await user.click(
      await within(editor).findByLabelText(/^Also apply to the \d+ matching/),
    );
    return editor;
  }
  const starred = async (services: Services) => {
    const provider = demoMail(services);
    const all = (await provider.listMailboxes()).find(
      ({ role }) => role === "all",
    );
    if (!all) throw new Error("no All mail");
    const { items } = await provider.listMessages({
      mailboxId: all.id,
      limit: 200,
    });
    return items.filter((message) => message.flags.flagged);
  };
  const byShop = (messages: Awaited<ReturnType<typeof starred>>) =>
    messages.filter(({ from }) => from?.address === "billing@shop.example");

  it("acts on what the conditions say when saving, not on what was counted before", async () => {
    const { user, services } = renderApp({
      hash: demoHash("inbox", "invoice"),
    });
    const editor = await starLikeThis(user);
    const before = await starred(services);
    expect(byShop(before)).toHaveLength(0);
    await user.type(within(editor).getByLabelText("From"), "-ads");
    // It stays, to untick it.
    expect(
      within(editor).getByLabelText("Also apply to matching messages"),
    ).toBeChecked();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await toastText("Filter created");
    expect(byShop(await starred(services))).toHaveLength(0);
    expect(
      (await demoFilters(services).load()).filters.at(-1)?.conditions.from,
    ).toEqual(["billing@shop.example-ads"]);
  });

  it("saves nothing when it can't look for matching mail, until it's unticked", async () => {
    const { user, services } = renderApp({
      hash: demoHash("inbox", "invoice"),
    });
    const editor = await starLikeThis(user);
    const search = vi
      .spyOn(demoMail(services), "listMessages")
      .mockRejectedValue(
        new MailError("provider", "Out of order", { status: 400 }),
      );
    await user.type(within(editor).getByLabelText("From"), "x");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await within(editor).findByRole("alert")).toHaveTextContent(
      "Couldn’t look for matching messages, so nothing was saved: Out of order",
    );
    expect((await demoFilters(services).load()).filters).toHaveLength(2);
    await user.click(
      within(editor).getByLabelText("Also apply to matching messages"),
    );
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Filter created");
    expect((await demoFilters(services).load()).filters).toHaveLength(3);
    search.mockRestore();
  });

  it("offers undo for what was done when a later step fails", async () => {
    const { user, services } = renderApp({
      hash: demoHash("inbox", "invoice"),
    });
    const editor = await starLikeThis(user);
    await user.click(within(editor).getByLabelText("Delete it"));
    const trash = vi
      .spyOn(demoMail(services), "trash")
      .mockRejectedValue(
        new MailError("provider", "Out of order", { status: 400 }),
      );
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Couldn’t apply the filter to existing mail: Out of order");
    expect(byShop(await starred(services)).length).toBeGreaterThan(0);
    expect((await demoFilters(services).load()).filters).toHaveLength(3);

    await undoToast(user);
    await waitFor(async () => {
      expect(byShop(await starred(services))).toHaveLength(0);
    });
    expect((await demoFilters(services).load()).filters).toHaveLength(2);
    trash.mockRestore();
  });

  it("looks at the newest 1,000 messages at most for attachments", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await subject("Welcome to the demo");
    const { provider } = workAccount(services);
    const inbox = (await provider.listMailboxes()).find(
      ({ role }) => role === "inbox",
    )!;
    const [message] = (
      await provider.listMessages({ mailboxId: inbox.id, limit: 1 })
    ).items;
    if (!message) throw new Error("no message");
    // An endless Inbox, one message in 100 with an attachment.
    let pages = 0;
    vi.spyOn(provider, "listMessages").mockImplementation(({ limit }) => {
      pages += 1;
      return Promise.resolve({
        items: Array.from({ length: limit }, (_, index) => ({
          ...message,
          id: `${message.id}-${String(pages)}-${String(index)}` as typeof message.id,
          hasAttachments: index === 0,
        })),
        nextCursor: `page-${String(pages)}` as never,
      });
    });
    const section = await openFilters(user);
    await chooseWork(user, section);
    await user.click(
      await within(section).findByRole("button", { name: "New filter" }),
    );
    const editor = await dialog("New rule");
    pages = 0;
    await user.click(within(editor).getByLabelText("Has an attachment"));
    await user.click(within(editor).getByLabelText("Mark as read"));
    expect(
      await within(editor).findByLabelText(
        "Also apply to the newest 10 matching messages",
      ),
    ).toBeInTheDocument();
    expect(pages).toBe(10);
  });
});

describe("Filter mail like this", () => {
  it("opens a filter for the sender and applies it to existing mail, undoably", async () => {
    const { user } = renderApp({ hash: demoHash("inbox", "invoice") });
    await subject("Your invoice 2026-1043");
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(
      within(screen.getByRole("menu", { name: "More actions" })).getByRole(
        "menuitem",
        { name: "Filter mail like this" },
      ),
    );
    const editor = await dialog("New filter");
    expect(within(editor).getByLabelText("From")).toHaveValue(
      "billing@shop.example",
    );
    await user.click(within(editor).getByLabelText("Star it"));
    // The demo has more mail from this sender than the one open.
    const apply = await within(editor).findByLabelText(
      /^Also apply to the \d+ matching messages$/,
    );
    await user.click(apply);
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText(/^Filter created and applied to \d+ messages$/);
    // Settings shows it, the message has its star.
    const settings = await dialog("Settings");
    await user.click(
      within(settings).getByRole("button", { name: "Close settings (Esc)" }),
    );
    const invoice = () =>
      screen.getByRole("option", { name: /Your invoice 2026-1043/ });
    await waitFor(() => {
      expect(invoice()).toHaveAccessibleName(/starred/);
    });

    await undoToast(user);
    await waitFor(() => {
      expect(invoice()).not.toHaveAccessibleName(/starred/);
    });
  });
});

describe("automatic replies", () => {
  it("are switched on in Settings, noticed above the list and turned off there", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    const section = await openFilters(user);
    expect(await within(section).findByText("Off")).toBeInTheDocument();
    await user.click(
      within(section).getByRole("button", { name: "Edit: Automatic replies" }),
    );
    const editor = await dialog("Automatic replies");
    expect(
      within(editor).getByRole("switch", { name: "Send automatic replies" }),
    ).toBeChecked();
    expect(within(editor).getByLabelText("Subject")).toHaveValue(
      "Out of office",
    );
    await user.click(
      within(editor).getByLabelText("Only reply to people in my contacts"),
    );
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Automatic replies are on");
    expect(await within(section).findByText("On")).toBeInTheDocument();

    await user.click(
      within(await dialog("Settings")).getByRole("button", {
        name: "Close settings (Esc)",
      }),
    );
    const notice = await screen.findByText(
      "Automatic replies are on for demo@example.com.",
    );
    await user.click(
      within(notice.parentElement!).getByRole("button", {
        name: "Turn off",
      }),
    );
    await toastText("Automatic replies are off");
    await waitFor(() => {
      expect(
        screen.queryByText("Automatic replies are on for demo@example.com."),
      ).toBeNull();
    });
    await user.keyboard("z");
    expect(
      await screen.findByText("Automatic replies are on for demo@example.com."),
    ).toBeInTheDocument();
  });
});

describe("the automatic reply's editor", () => {
  const typeInto = (element: HTMLElement, text: string) => {
    const editor = "editor" in element ? (element.editor as Editor) : undefined;
    act(() => {
      editor?.commands.insertContent(text);
    });
  };
  async function openReply(user: User) {
    const section = await openFilters(user);
    await chooseWork(user, section);
    await user.click(
      await within(section).findByRole("button", {
        name: "Edit: Automatic replies",
      }),
    );
    return dialog("Automatic replies");
  }
  const outside = (editor: HTMLElement) =>
    within(editor).getByRole("textbox", {
      name: "Message for people outside your organisation",
    });

  it("shows the message it saves after choosing nobody and everyone again", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await subject("Welcome to the demo");
    const editor = await openReply(user);
    await user.click(within(editor).getByLabelText("Everyone"));
    typeInto(outside(editor), "Call Eva. ");
    await user.click(within(editor).getByLabelText("Don’t reply"));
    await user.click(within(editor).getByLabelText("Everyone"));
    expect(outside(editor)).toHaveTextContent(/Call Eva\./);
    await user.click(within(editor).getByRole("button", { name: "Save" }));
    await toastText("Automatic replies are on");
    const reply = await workAccount(services).filters?.autoReply();
    expect(reply?.outside?.text).toContain("Call Eva.");
  });

  it("stays open when reloading the filters fails", async () => {
    const { user, services } = renderApp({ workAccount: true });
    await subject("Welcome to the demo");
    const editor = await openReply(user);
    typeInto(
      within(editor).getByRole("textbox", { name: /^Message for people in/ }),
      "Back in January. ",
    );
    const { account, filters } = workAccount(services);
    const load = vi
      .spyOn(filters!, "load")
      .mockRejectedValue(new MailError("provider", "Offline", { status: 400 }));
    await act(async () => {
      await services.queryClient.refetchQueries({
        queryKey: queryKeys.filters(account.id),
      });
      // The failure reaches the page a moment later.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(load).toHaveBeenCalled();
    expect(
      services.queryClient.getQueryState(queryKeys.filters(account.id))?.status,
    ).toBe("error");
    expect(editor).toBeInTheDocument();
    expect(within(editor).getByText(/Back in January\./)).toBeInTheDocument();
  });
});

describe("filters of a mail server (Sieve)", () => {
  /** Adds the mail server account me@home.example. */
  async function addMailServer(user: User) {
    await user.click(screen.getByText("Accounts"));
    await user.click(screen.getByRole("button", { name: "Add account" }));
    const wizard = await screen.findByRole("dialog", { name: "Add account" });
    await user.click(
      within(wizard).getByRole("button", { name: /^Other mail server/ }),
    );
    await user.type(screen.getByLabelText("Email address"), "me@home.example");
    await user.type(screen.getByLabelText("Your name"), "Me Myself");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.type(await screen.findByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await toastText("Connected me@home.example");
  }

  it("uses another server when none is found, and edits the script", async () => {
    const sieve = fakeSieveBridge({
      server: null,
      script: [
        'require ["fileinto"];',
        "# rule:[Lists]",
        'if header :contains "subject" "[list]"',
        "{",
        '\tfileinto "Lists";',
        "}",
        "",
      ].join("\r\n"),
    });
    const { user } = renderApp({
      imap: fakeImapBridge({
        folders: [{ name: "Lists" }, { name: "Trash", role: "trash" }],
      }).bridge,
      sieve: sieve.bridge,
    });
    await subject("Welcome to the demo");
    await addMailServer(user);
    const section = await openFilters(user);
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "Account" }),
      "me@home.example",
    );
    expect(
      await within(section).findByText(/offers no filters to mail programs/),
    ).toBeInTheDocument();
    await user.clear(within(section).getByLabelText("Filter server"));
    await user.type(
      within(section).getByLabelText("Filter server"),
      "sieve.home.example",
    );
    await user.click(within(section).getByRole("button", { name: "Connect" }));
    await waitFor(() => {
      expect(rows(section)).toEqual([
        "ListsSubject “[list]” → : move to Lists",
      ]);
    });
    expect(
      within(section).getByText("Filter server: sieve.home.example"),
    ).toBeInTheDocument();

    await user.click(
      within(section).getByRole("switch", { name: /^On: Lists/ }),
    );
    await toastText("Filter switched off");
    expect(sieve.state.script).toContain("if false # ");
    expect(sieve.state.writes.at(-1)?.expected).toContain(
      'if header :contains "subject" "[list]"',
    );
    await undoToast(user);
    await waitFor(() => {
      expect(sieve.state.script).not.toContain("if false");
    });
    expect(
      within(section).getByRole("switch", { name: /^On: Lists/ }),
    ).toBeChecked();
  });
});
