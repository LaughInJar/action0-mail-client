import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { objectUrlBlobs } from "../test/objectUrls";
import { fakeDesktopPlatform } from "../test/desktopPlatform";
import { demoHash, renderApp } from "../test/renderApp";

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
// The editor loads on first use; on a cold CI machine that takes a moment.
const composer = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const SAVE_WAIT = { timeout: 4000 };
vi.setConfig({ testTimeout: 15_000 });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Records `<a download>` clicks instead of navigating (jsdom can't). */
function captureDownloads() {
  const downloads: { name: string; type: string | undefined }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({
      name: this.download,
      type: objectUrlBlobs.get(this.href)?.type,
    });
  });
  return downloads;
}

/** A drag event carrying files (jsdom has no DataTransfer). */
function fileEvent(type: string, files: File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { files, types: ["Files"], dropEffect: "none" },
  });
  return event;
}

const fileInput = () =>
  document.querySelector<HTMLInputElement>(
    '[data-own-keys] input[type="file"]',
  );
const chips = () =>
  within(screen.getByRole("list", { name: "Attachments" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);

describe("received attachments", () => {
  it("lists files that have a Content-ID, but not the text's pictures", async () => {
    const { user } = renderApp({ hash: demoHash("inbox", "invoice") });
    await subject("Your invoice 2026-1043");
    const files = await screen.findByRole("region", { name: "Attachments" });
    expect(within(files).getAllByRole("listitem")).toHaveLength(1);
    expect(files).toHaveTextContent("invoice-2026-1043.pdf");
    // The logo of this mail is shown in its text.
    await user.click(screen.getByRole("option", { name: /New logo draft/ }));
    await subject("New logo draft");
    await screen.findByTitle(/New logo draft/);
    expect(screen.queryByRole("region", { name: "Attachments" })).toBeNull();
  });

  it("opens images in the viewer, with ← / → and Esc", async () => {
    const { user } = renderApp({ hash: demoHash("inbox", "photos") });
    await subject("Photos from the hike");
    await user.click(screen.getByRole("button", { name: "Open summit.svg" }));
    const viewer = await screen.findByRole("dialog", { name: "summit.svg" });
    expect(within(viewer).getByText("1 of 2")).toBeInTheDocument();
    const image = await within(viewer).findByRole("img", {
      name: "summit.svg",
    });
    expect(objectUrlBlobs.get(image.getAttribute("src") ?? "")?.type).toBe(
      "image/svg+xml",
    );

    await user.keyboard("{ArrowRight}");
    expect(
      await screen.findByRole("dialog", { name: "sunset.svg" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("only downloads other files, never shown as a page", async () => {
    const downloads = captureDownloads();
    const open = vi.spyOn(window, "open");
    const { user } = renderApp({ hash: demoHash("inbox", "photos") });
    await subject("Photos from the hike");
    // An HTML file has no Open, just Download.
    await user.click(
      screen.getByRole("button", { name: "Download route.html" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Download summit.svg" }),
    );
    await waitFor(() => {
      expect(downloads).toEqual([
        { name: "route.html", type: "application/octet-stream" },
        { name: "summit.svg", type: "application/octet-stream" },
      ]);
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("opens PDFs in a new tab, always as PDF", async () => {
    const tab = { opener: window, location: { href: "" }, close: vi.fn() };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValue(tab as unknown as Window);
    const { user } = renderApp({ hash: demoHash("inbox", "invoice") });
    await subject("Your invoice 2026-1043");
    await user.click(
      screen.getByRole("button", { name: "Open invoice-2026-1043.pdf" }),
    );
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    await waitFor(() => {
      expect(tab.location.href).toMatch(/^blob:/);
    });
    expect(objectUrlBlobs.get(tab.location.href)?.type).toBe("application/pdf");
  });

  it("says when no app opens a PDF", async () => {
    const desktop = fakeDesktopPlatform();
    desktop.platform.openFileLater.mockReturnValue(
      vi.fn(() => Promise.reject(new Error("no program for PDF files"))),
    );
    const { user } = renderApp({
      platform: desktop.platform,
      hash: demoHash("inbox", "invoice"),
    });
    await subject("Your invoice 2026-1043");
    await user.click(
      screen.getByRole("button", { name: "Open invoice-2026-1043.pdf" }),
    );
    expect(
      await screen.findByText(/no program for PDF files/),
    ).toBeInTheDocument();
  });
});

describe("attaching files", () => {
  it("adds files with the paperclip and removes them again", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    const input = fileInput();
    expect(input).not.toBeNull();
    if (!input) return;
    await user.upload(input, [
      new File(["hello"], "notes.txt", { type: "text/plain" }),
      new File(["%PDF"], "plan.pdf", { type: "application/pdf" }),
    ]);
    expect(chips()).toEqual(["notes.txt5 B", "plan.pdf4 B"]);
    await user.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    expect(chips()).toEqual(["plan.pdf4 B"]);
  });

  it("refuses files that would exceed the limit, and says why", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    const dialog = await composer("New message");
    const huge = new File(["x"], "huge.mov", { type: "video/quicktime" });
    Object.defineProperty(huge, "size", { value: 26 * 1024 * 1024 });
    const input = fileInput();
    if (!input) throw new Error("no file input");
    await user.upload(input, huge);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "With this file the mail would carry 26 MB of attachments; the limit is 25 MB.",
    );
    expect(
      within(dialog).queryByRole("list", { name: "Attachments" }),
    ).not.toBeInTheDocument();
  });

  it("attaches files dropped on the composer", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    const dialog = await composer("New message");
    const file = new File(["data"], "data.csv", { type: "text/csv" });
    act(() => {
      dialog.dispatchEvent(fileEvent("dragenter", [file]));
    });
    expect(
      within(dialog).getByText(/Drop files to attach/),
    ).toBeInTheDocument();
    act(() => {
      dialog.dispatchEvent(fileEvent("drop", [file]));
    });
    expect(chips()).toEqual(["data.csv4 B"]);
    expect(within(dialog).queryByText(/Drop files to attach/)).toBeNull();
  });

  it("starts a new mail with files dropped anywhere", async () => {
    renderApp();
    await subject("Welcome to the demo");
    const file = new File(["data"], "report.txt", { type: "text/plain" });
    act(() => {
      document.body.dispatchEvent(fileEvent("dragenter", [file]));
    });
    expect(
      screen.getByText("Drop to start a new mail with these files"),
    ).toBeInTheDocument();
    act(() => {
      document.body.dispatchEvent(fileEvent("drop", [file]));
    });
    await composer("New message");
    expect(chips()).toEqual(["report.txt4 B"]);
  });

  it("pastes pictures into the text inline, and they survive the draft", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Pic");
    const body = document.getElementById("composer-body");
    if (!body) throw new Error("no editor");
    const picture = new File(["<svg/>"], "shot.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { files: [picture], types: ["Files"], getData: () => "" },
    });
    act(() => {
      body.dispatchEvent(paste);
    });
    const inline = body.querySelector("img[data-cid]");
    expect(inline).not.toBeNull();
    expect(inline?.getAttribute("src")).toMatch(/^blob:/);
    // Inline pictures aren't listed as attachments.
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();

    await screen.findByText("Saved", {}, SAVE_WAIT);
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("treeitem", { name: /^Drafts/ }));
    await user.click(await screen.findByRole("option", { name: /Pic/ }));
    await composer("Pic");
    await waitFor(() => {
      expect(
        document
          .querySelector("#composer-body img[data-cid]")
          ?.getAttribute("src"),
      ).toMatch(/^blob:/);
    }, SAVE_WAIT);
  });

  /** Pastes into the text what a program puts on the clipboard. */
  function pasteInto(
    element: Element,
    { files, html }: { files: File[]; html: string },
  ) {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        files,
        types: ["Files", "text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });
    act(() => {
      element.dispatchEvent(paste);
    });
  }

  it("pastes cells from a spreadsheet as a table, not as a picture", async () => {
    const { user, services } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    await user.type(screen.getByRole("textbox", { name: "Subject" }), "Costs");
    const body = document.getElementById("composer-body");
    if (!body) throw new Error("no editor");
    // Excel's own HTML, with a picture of the cells next to it.
    pasteInto(body, {
      files: [new File(["png"], "image.png", { type: "image/png" })],
      html: `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style><!-- td { color: black } --></style></head><body><table border=0 width=128><col width=64 span=2><!--StartFragment--><tr height=20><td height=20 class=xl65 width=64>Rent</td><td align=right width=64>4200</td></tr><tr><td>Heating</td><td></td></tr><!--EndFragment--></table></body></html>`,
    });
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
    expect(body.querySelector("img")).toBeNull();
    expect(
      [...body.querySelectorAll("tr")].map((row) =>
        [...row.children].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["Rent", "4200"],
      ["Heating", ""],
    ]);

    // The mail has the borders itself, and the text version one line per row.
    await screen.findByText("Saved", {}, SAVE_WAIT);
    const provider = services.registry.list()[0]?.provider;
    const drafts = (await provider?.listMailboxes())?.find(
      ({ role }) => role === "drafts",
    );
    const [row] =
      (drafts &&
        (await provider?.listMessages({ mailboxId: drafts.id, limit: 1 }))
          ?.items) ??
      [];
    const saved = row && (await provider?.getMessage(row.id));
    expect(saved?.body.html).toMatch(
      /<table style="border-collapse: collapse;"><tbody><tr><td style="[^"]*border: 1px solid/,
    );
    expect(saved?.body.text).toContain("Rent 4200\nHeating");

    // Reopened, it's still a table.
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("treeitem", { name: /^Drafts/ }));
    await user.click(await screen.findByRole("option", { name: /Costs/ }));
    await composer("Costs");
    await waitFor(() => {
      expect(document.querySelectorAll("#composer-body table td")).toHaveLength(
        4,
      );
    }, SAVE_WAIT);
  });

  it("still pastes a copied picture whose HTML only shows it", async () => {
    const { user } = renderApp();
    await subject("Welcome to the demo");
    await user.keyboard("c");
    await composer("New message");
    const body = document.getElementById("composer-body");
    if (!body) throw new Error("no editor");
    pasteInto(body, {
      files: [new File(["png"], "image.png", { type: "image/png" })],
      html: `<meta charset='utf-8'><img src="https://example.org/a.png" alt="Lake"/>`,
    });
    expect(body.querySelectorAll("img[data-cid]")).toHaveLength(1);
    expect(body.innerHTML).not.toContain("example.org");
  });
});
