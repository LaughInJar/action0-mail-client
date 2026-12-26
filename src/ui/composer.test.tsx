import { act, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import { createDemoData } from "../providers/fake/demoData";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { demoHash, renderApp, TEST_NOW } from "../test/renderApp";
import { mockViewport } from "../test/viewport";

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
// The editor loads on first use; on a cold CI machine that takes a moment.
const composer = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const field = (name: string) => screen.getByRole("combobox", { name });
const suggestion = async (name: RegExp) =>
  within(
    await screen.findByRole("listbox", { name: "Suggestions" }),
  ).findByRole("option", { name });
const SAVE_WAIT = { timeout: 4000 };

/** Waits until the Drafts folder shows `count` drafts. */
async function draftCount(count: number): Promise<HTMLElement> {
  let item: HTMLElement | undefined;
  await waitFor(() => {
    item = screen
      .getAllByRole("treeitem")
      .find((element) => element.textContent.startsWith("Drafts"));
    expect(item?.textContent).toMatch(
      new RegExp(`^Drafts, ${String(count)} drafts?$`),
    );
  }, SAVE_WAIT);
  if (!item) throw new Error("No Drafts folder");
  return item;
}

// Drafts save 2 s after the last edit; these tests wait for that.
vi.setConfig({ testTimeout: 15_000 });

/** The Tiptap editor of the message text (ProseMirror can't be typed into in jsdom). */
function writeBody(text: string) {
  // Tiptap keeps its editor on the element.
  const element = document.getElementById("composer-body");
  const editor =
    element && "editor" in element ? (element.editor as Editor) : undefined;
  act(() => {
    editor?.commands.insertContent(text);
  });
}

describe("writing a new mail", () => {
  it("never swaps a typed address for a suggestion of an earlier text", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const provider = services.registry.list()[0]?.provider;
    if (!provider) throw new Error("No account");
    // The contacts answer the first letters at once, then not any more.
    const searchContacts = provider.searchContacts.bind(provider);
    const waiting: (() => void)[] = [];
    vi.spyOn(provider, "searchContacts").mockImplementation(
      async (query, signal) => {
        if (query !== "ann")
          await new Promise<void>((resolve) => waiting.push(resolve));
        return searchContacts(query, signal);
      },
    );
    await user.keyboard("c");
    await composer("New message");
    await user.keyboard("ann");
    await suggestion(/Anna Berger/);
    const chips = () =>
      screen
        .queryAllByRole("button", { name: /^Remove (?!the signature)/ })
        .map((button) => button.getAttribute("aria-label"));

    // Goes on typing somebody else, then Enter right away.
    await user.keyboard("ika@example.net");
    expect(screen.queryByRole("listbox", { name: "Suggestions" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(chips()).toEqual(["Remove annika@example.net"]);

    // Letters that still fit the suggestion keep it.
    await user.keyboard("ann");
    await suggestion(/Anna Berger/);
    await user.keyboard("a b{Tab}");
    expect(chips()).toEqual([
      "Remove annika@example.net",
      "Remove Anna Berger",
    ]);
  });

  it("takes a complete address as typed, unless another is chosen", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const provider = services.registry.list()[0]?.provider;
    if (!provider) throw new Error("No account");
    vi.spyOn(provider, "searchContacts").mockResolvedValue([
      { name: "Max Muster", address: "max@example.com.au" },
      { name: "Max", address: "max@example.com" },
    ]);
    await user.keyboard("c");
    await composer("New message");
    const selected = () =>
      within(screen.getByRole("listbox", { name: "Suggestions" }))
        .getAllByRole("option")
        .filter((option) => option.getAttribute("aria-selected") === "true")
        .map((option) => option.textContent);

    // Another one's address begins the same way: not that one.
    await user.keyboard("max@example.co");
    await suggestion(/Max Muster/);
    expect(selected()).toEqual([]);
    expect(field("To")).not.toHaveAttribute("aria-activedescendant");
    await user.keyboard("{Enter}");
    // The very same one: with its name.
    await user.keyboard("max@example.com");
    await waitFor(() => {
      expect(selected()).toEqual(["Max max@example.com"]);
    });
    await user.keyboard("{Enter}");
    // Chosen with the arrow keys.
    await user.keyboard("max@example.org");
    await suggestion(/Max Muster/);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      screen
        .getAllByRole("button", { name: /^Remove (?!the signature)/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Remove max@example.co", "Remove Max", "Remove Max Muster"]);
  });

  it("suggests recipients, saves a draft, and sends after the undo period", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    const dialog = await composer("New message");
    expect(field("To")).toHaveFocus();

    await user.keyboard("ann");
    await user.click(await suggestion(/Anna Berger/));
    await user.type(field("To"), "demo@example.com,");
    expect(
      within(dialog).getByRole("button", { name: "Remove Anna Berger" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Remove demo@example.com" }),
    ).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Hello");
    writeBody("Hi there");
    expect(
      await within(dialog).findByText("Saved", {}, SAVE_WAIT),
    ).toBeVisible();
    await draftCount(2);

    // Send, take it back with z, send again and skip the wait.
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText(/Sending “Hello” in 30 s/)).toBeInTheDocument();
    await user.keyboard("z");
    expect(await composer("Hello")).toBeInTheDocument();
    expect(screen.queryByText(/Sending “Hello”/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Send/ }));
    await user.click(screen.getByRole("button", { name: "Send now" }));
    expect(await toastText("Message sent")).toBeInTheDocument();

    // Sent to Anna and to myself: it's in Sent and in the Inbox.
    expect(
      await screen.findByRole("option", { name: /Hello — Hi there/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("treeitem", { name: /^Sent/ }));
    expect(
      await screen.findByRole("option", { name: /Hello — Hi there/ }),
    ).toBeInTheDocument();
    await draftCount(1);
  });

  it("checks the recipients and asks before sending without a subject", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    const dialog = await composer("New message");

    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Add at least one recipient.",
    );
    await user.type(field("To"), "nobody{Tab}");
    await user.click(field("To"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "“nobody” isn’t a valid address.",
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Remove nobody" }),
    );
    await user.type(field("To"), "anna@example.org{Enter}");
    await user.keyboard("{Control>}{Enter}{/Control}");
    const question = within(dialog).getByRole("alertdialog", {
      name: "Send without a subject?",
    });
    expect(
      within(question).getByRole("button", { name: "Send anyway" }),
    ).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText(/Sending “\(no subject\)” in 30 s/),
    ).toBeInTheDocument();
  });

  it("discards a draft, and z brings it back", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Oops");
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(await toastText("Draft discarded")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("z");
    expect(await composer("Oops")).toBeInTheDocument();
  });

  it("falls back to recent mail when contacts are unavailable, and says why", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    const provider = services.registry.list()[0]?.provider as FakeMailProvider;
    provider.contactsUnavailable = true;
    await user.keyboard("c");
    await composer("New message");
    await user.keyboard("sophie");
    expect(await suggestion(/Sophie Wagner/)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Demo contacts are switched off. Suggestions come from your recent mail.",
      ),
    ).toBeInTheDocument();
  });
});

describe("replies and forwards", () => {
  it("replies with the quote, keeps the draft on Esc and reopens it from Drafts", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("r");
    const dialog = await composer("Re: Welcome to the demo");
    expect(
      within(dialog).getByRole("button", { name: "Remove action0" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Quoted text")).toBeInTheDocument();
    await waitFor(() => {
      expect(document.getElementById("composer-body")).toHaveFocus();
    });
    writeBody("Thanks!");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(await draftCount(2));
    await user.click(
      await screen.findByRole("option", { name: /Re: Welcome to the demo/ }),
    );
    const reopened = await composer("Re: Welcome to the demo");
    expect(within(reopened).getByText("Quoted text")).toBeInTheDocument();
    expect(document.getElementById("composer-body")).toHaveTextContent(
      /^Thanks!$/,
    );
  });

  it("replies to everyone, and forwards with the original's files", async () => {
    const { user } = renderApp({ hash: demoHash("inbox", "wide") });
    await subject("Client project overview");
    await user.keyboard("{Shift>}R{/Shift}");
    const replyAll = await composer("Re: Client project overview");
    expect(
      within(replyAll).getByRole("button", { name: "Remove Mia Steiner" }),
    ).toBeInTheDocument();
    expect(field("Cc")).toBeInTheDocument();
    expect(
      within(replyAll).getByRole("button", { name: "Remove Jonas Gruber" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(
      await screen.findByRole("option", { name: /Your invoice 2026-1043/ }),
    );
    await subject("Your invoice 2026-1043");
    await user.click(screen.getByRole("button", { name: "Forward (f)" }));
    const forward = await composer("Fwd: Your invoice 2026-1043");
    expect(
      within(
        within(forward).getByRole("list", { name: "Attachments" }),
      ).getByText("invoice-2026-1043.pdf"),
    ).toBeInTheDocument();
    expect(field("To")).toHaveFocus();
  });

  it("forwards a file that has a Content-ID the text doesn't show", async () => {
    const { user } = renderApp({
      hash: demoHash("inbox", "invoice"),
      data: () => {
        const data = createDemoData(TEST_NOW);
        return {
          ...data,
          messages: data.messages.map((message) => ({
            ...message,
            attachments: message.attachments.map((part) => ({
              contentId: "f_abc",
              ...part,
            })),
          })),
        };
      },
    });
    await subject("Your invoice 2026-1043");
    await user.keyboard("f");
    const forward = await composer("Fwd: Your invoice 2026-1043");
    expect(
      within(
        within(forward).getByRole("list", { name: "Attachments" }),
      ).getByText("invoice-2026-1043.pdf"),
    ).toBeInTheDocument();
  });
});

describe("composer on phones", () => {
  it("opens full screen in the URL, and Back closes it", async () => {
    const { user, services } = renderApp({ viewport: "narrow" });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    await user.click(screen.getByRole("button", { name: "Compose" }));
    const dialog = await composer("New message");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() => {
      expect(window.location.hash).toContain("compose=new");
    });
    act(() => {
      services.router.back();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(window.location.hash).not.toContain("compose");
  });

  it("gives the URL back when the window gets wider, and stays open", async () => {
    const { user, services } = renderApp({ viewport: "medium" });
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    await waitFor(() => {
      expect(window.location.hash).toContain("compose=new");
    });
    writeBody("Half a mail");
    act(() => {
      mockViewport("wide");
    });
    await waitFor(() => {
      expect(window.location.hash).not.toContain("compose");
    });
    expect(await composer("New message")).toBeInTheDocument();

    // Back is for the page again: the composer stays.
    await user.click(screen.getByRole("button", { name: /^Close \(/ }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New message" })).toBeNull();
    });
    await user.keyboard("j");
    await user.keyboard("c");
    await composer("New message");
    act(() => {
      services.router.back();
    });
    expect(await composer("New message")).toBeInTheDocument();

    // Narrower again: Back closes it.
    act(() => {
      mockViewport("medium");
    });
    await waitFor(() => {
      expect(window.location.hash).toContain("compose=");
    });
    act(() => {
      services.router.back();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "New message" })).toBeNull();
    });
  });
});
