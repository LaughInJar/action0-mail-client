import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MailError } from "../core/errors";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

type ListMessages = FakeMailProvider["listMessages"];

const list = () => screen.findByRole("listbox", { name: /Inbox/ });
const rows = () => screen.queryAllByRole("option");

/**
 * The demo, whose lists come in pages of three messages. `next` answers
 * requests for further pages (`real`: as the provider would).
 */
function start(
  next: (
    real: () => ReturnType<ListMessages>,
    signal: AbortSignal | undefined,
  ) => ReturnType<ListMessages>,
) {
  const app = renderApp();
  const provider = app.services.registry.list()[0]
    ?.provider as FakeMailProvider;
  const listMessages = provider.listMessages.bind(provider);
  const further = vi.fn(next);
  vi.spyOn(provider, "listMessages").mockImplementation((query, signal) => {
    const real = () => listMessages({ ...query, limit: 3 }, signal);
    return query.cursor === undefined ? real() : further(real, signal);
  });
  return { ...app, further };
}

describe("a list's next page", () => {
  it("loads when everything loaded has been archived", async () => {
    let first = true;
    const { user, further } = start((real, signal) => {
      if (!first) return real();
      first = false;
      // Still on its way when the rows go, which stops it.
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });
    await list();
    await waitFor(() => {
      expect(further).toHaveBeenCalledTimes(1);
    });
    const loaded = rows().map((row) => row.textContent);
    expect(loaded).toHaveLength(3);
    await user.keyboard("x{Shift>}jj{/Shift}");
    expect(await screen.findByText("3 selected")).toBeInTheDocument();
    await user.keyboard("a");
    await waitFor(() => {
      expect(rows().length).toBeGreaterThan(0);
      expect(rows()[0]?.textContent).not.toBe(loaded[0]);
    });
    expect(screen.queryByText("No messages here.")).not.toBeInTheDocument();
  });

  it("isn't asked for again and again when it fails", async () => {
    let broken = true;
    const { user, further } = start((real) =>
      broken
        ? Promise.reject(new MailError("network", "No connection."))
        : real(),
    );
    const failure = await within(await list()).findByRole("alert");
    expect(failure).toHaveTextContent(/^Couldn’t load more messages: /);
    // Moving on doesn't ask again, and what's there stays.
    await user.keyboard("jj");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(further).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(3);

    broken = false;
    await user.click(
      within(await list()).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() => {
      expect(rows().length).toBeGreaterThan(3);
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says at the end what a list over several folders leaves out", async () => {
    const app = renderApp();
    const provider = app.services.registry.list()[0]
      ?.provider as FakeMailProvider;
    const listMessages = provider.listMessages.bind(provider);
    vi.spyOn(provider, "listMessages").mockImplementation(
      async (query, signal) => ({
        ...(await listMessages(query, signal)),
        perFolder: 2000,
      }),
    );
    await app.user.click(
      await screen.findByRole("treeitem", { name: /^Receipts/ }),
    );
    expect(
      await screen.findByText(
        "This list only has the newest 2,000 messages of each folder.",
      ),
    ).toBeInTheDocument();
  });
});
