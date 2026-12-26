/** The AI assistant when something goes wrong: answers that end early, no models, impatient clicks. */
import { act, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import type { AiServiceConfig } from "../ai/types";
import type { AppSettings } from "../state/settings";
import { UI_STATE_KEY } from "../state/uiStore";
import { fakeAiBackend, type FakeAiOptions } from "../test/aiBackend";
import { renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

const CLAUDE: AiServiceConfig = { id: "c1", kind: "anthropic" };
const DRAFT = "<p>Hello Anna,</p><p>the plan has three parts.</p>";
const DRAFT_TEXT = "Hello Anna,\nthe plan has three parts.";

/** The app with Claude set up and the welcome mail open. */
async function start(
  options: FakeAiOptions = {},
  settings: Partial<AppSettings> = {},
) {
  window.localStorage.setItem(
    UI_STATE_KEY,
    JSON.stringify({
      state: {
        settings: { aiServices: [CLAUDE], aiNoticed: ["c1"], ...settings },
      },
      version: 1,
    }),
  );
  const ai = fakeAiBackend({ keyed: ["c1"], ...options });
  const app = renderApp({ ai: ai.backend });
  await screen.findByRole("heading", { level: 1, name: "Welcome to the demo" });
  return { ...app, ai };
}

const panel = () => screen.findByRole("region", { name: "AI assistant" });

/** A new mail with a draft, its AI field open. */
async function startDraft(options: FakeAiOptions = {}, html = DRAFT) {
  const app = await start(options);
  await app.user.keyboard("c");
  const dialog = await screen.findByRole(
    "dialog",
    { name: "New message" },
    { timeout: 5000 },
  );
  const body = document.getElementById("composer-body");
  const editor = body && "editor" in body ? (body.editor as Editor) : undefined;
  if (!editor) throw new Error("no editor");
  act(() => {
    editor.commands.setContent(html, { emitUpdate: true });
  });
  await app.user.click(
    within(dialog).getByRole("button", { name: "Write with AI (Ctrl+J)" }),
  );
  return {
    ...app,
    editor,
    dialog: within(dialog),
    text: () => editor.getText({ blockSeparator: "\n" }),
    body: () => app.services.uiStore.getState().composer?.body,
  };
}

/** A promise the test settles. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((done) => {
    open = done;
  });
  return { promise, open };
}

describe("AI answers that end early", () => {
  it("say so below a summary, which stays for follow-up questions", async () => {
    const { user, ai } = await start({
      answer: (asked) =>
        asked.messages.length === 1 ? "The first half" : "On Friday.",
      stopReason: (asked) =>
        asked.messages.length === 1 ? "max_tokens" : "end_turn",
    });
    await user.keyboard("b");
    const region = within(await panel());
    expect(await region.findByRole("alert")).toHaveTextContent(
      "The answer reached Claude’s length limit and ends early.",
    );
    await user.type(region.getByRole("textbox"), "When?{Enter}");
    expect(await region.findByText("On Friday.")).toBeVisible();
    expect(region.getByText("The first half")).toBeVisible();
    expect(ai.asked[1]?.messages).toHaveLength(3);
  });

  it("give the old text back when they rewrite the draft", async () => {
    const { user, dialog, text, body } = await startDraft({
      answer: () => "Dear Anna, the plan has",
      stopReason: () => "max_tokens",
    });
    await user.click(
      dialog.getByRole("button", { name: "Fix spelling & grammar" }),
    );
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "The answer reached Claude’s length limit and ends early. Your text is back as it was. Select a part of it and change it piece by piece.",
    );
    expect(text()).toBe(DRAFT_TEXT);
    expect(body()).toBe(DRAFT);
    expect(dialog.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("stay, with a note, when they write a new text", async () => {
    const { user, dialog, text } = await startDraft(
      { answer: () => "Dear team, on Friday", stopReason: () => "max_tokens" },
      "<p></p>",
    );
    await user.click(dialog.getByRole("button", { name: "Write" }));
    const note = await dialog.findByRole("alert");
    expect(note).toHaveTextContent(/length limit and ends early\.$/);
    expect(text()).toBe("Dear team, on Friday");
    await user.click(dialog.getByRole("button", { name: "Undo" }));
    expect(text().trim()).toBe("");
  });
});

describe("while the AI writes", () => {
  it("the mail can't be sent, and closing keeps the old text", async () => {
    const wait = gate();
    const { user, dialog, text, body, services } = await startDraft({
      answer: () => "Dear Anna, new words",
      hold: () => wait.promise,
    });
    act(() => {
      const { composer, updateComposer } = services.uiStore.getState();
      updateComposer(
        composer?.key ?? 0,
        { to: [{ address: "anna@example.org" }], subject: "Plan" },
        false,
      );
    });
    await user.click(dialog.getByRole("button", { name: "Shorter" }));
    await waitFor(() => {
      expect(text().trim()).toBe("Dear");
    });
    // What's saved meanwhile is the whole old text.
    expect(body()).toBe(DRAFT);
    await user.click(dialog.getByRole("button", { name: /^Send\s*Ctrl/ }));
    const note = "The AI is still writing.";
    expect(dialog.getByRole("alert")).toHaveTextContent(note);
    expect(services.uiStore.getState().pendingSends).toHaveLength(0);

    wait.open();
    await waitFor(() => {
      expect(text()).toBe("Dear Anna, new words");
    });
    expect(body()).toBe("<p>Dear Anna, new words</p>");
    expect(dialog.queryByRole("alert")).toBeNull();
    await user.click(dialog.getByRole("button", { name: /^Send\s*Ctrl/ }));
    expect(services.uiStore.getState().pendingSends).toHaveLength(1);
  });

  it("closing the composer saves the draft as it was", async () => {
    const wait = gate();
    const { user, dialog, text, services } = await startDraft({
      answer: () => "Dear Anna, new words",
      hold: () => wait.promise,
    });
    const provider = services.registry.list()[0]?.provider;
    if (!provider) throw new Error("no account");
    const save = vi.spyOn(provider, "saveDraft");
    await user.click(dialog.getByRole("button", { name: "Shorter" }));
    await waitFor(() => {
      expect(text().trim()).toBe("Dear");
    });
    await user.click(dialog.getByRole("button", { name: /^Close \(/ }));
    await waitFor(() => {
      expect(save).toHaveBeenCalled();
    });
    expect(save.mock.calls.at(-1)?.[0].html).toContain(
      "the plan has three parts.",
    );
    wait.open();
  });

  it("a second click starts nothing, also while the first-use note is open", async () => {
    const { user, ai } = await start({}, { aiNoticed: [] });
    await user.keyboard("b");
    const note = await screen.findByRole("alertdialog", {
      name: "Send mail to Claude?",
    });
    await user.keyboard("b");
    await user.click(within(note).getByRole("button", { name: "Continue" }));
    expect(
      await within(await panel()).findByText("An answer from the AI."),
    ).toBeVisible();
    expect(ai.asked).toHaveLength(1);
  });
});

describe("the AI's models", () => {
  it("that can't be loaded are named as the problem, and a question isn't lost", async () => {
    let offline = true;
    const { user, ai } = await start({ failModels: () => offline });
    await user.keyboard("b");
    const region = within(await panel());
    expect(await region.findByRole("alert")).toHaveTextContent(
      "Couldn’t load the models. Claude didn’t answer.",
    );
    const field = region.getByRole("textbox");
    await user.type(field, "When is it due?{Enter}");
    expect(field).toHaveValue("When is it due?");
    expect(ai.asked).toHaveLength(0);

    offline = false;
    await user.click(region.getByRole("button", { name: "Try again" }));
    expect(await region.findByText("An answer from the AI.")).toBeVisible();
    expect(region.queryByRole("alert")).toBeNull();
    await user.type(field, "{Enter}");
    await waitFor(() => {
      expect(ai.asked).toHaveLength(2);
    });
    expect(field).toHaveValue("");
  });

  it("are also asked for again in the composer", async () => {
    let offline = true;
    const { user, dialog } = await startDraft({ failModels: () => offline });
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Couldn’t load the models.",
    );
    expect(dialog.getByRole("button", { name: "Rewrite" })).toBeDisabled();
    offline = false;
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(dialog.queryByRole("alert")).toBeNull();
    });
  });

  it("close with the button that opened them", async () => {
    const { user } = await start();
    await user.keyboard("b");
    const button = await within(await panel()).findByRole("button", {
      name: /^AI service and model/,
    });
    await user.click(button);
    expect(
      await screen.findByRole("listbox", { name: /model/i }),
    ).toBeVisible();
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
  });
});
