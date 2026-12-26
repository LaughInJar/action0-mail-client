// @vitest-environment node
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { StaticAuthSession } from "../../auth/staticSession";
import type { OutgoingAttachment } from "../../core/compose";
import { isMailError } from "../../core/errors";
import {
  asAttachmentId,
  asDraftId,
  asMailboxId,
  asMessageId,
  asSyncToken,
  asThreadId,
} from "../../core/ids";
import type { ChangeSet, ListMessagesQuery } from "../../core/provider";
import { MemoryStorage } from "../../test/memoryStorage";
import { FakeGraph } from "../../test/graphServer";
import {
  ALL_VIEW_ID,
  CATEGORIES_GROUP_ID,
  categoryId,
  FLAGGED_VIEW_ID,
  FOCUSED_VIEW_ID,
  OTHER_VIEW_ID,
} from "./folders";
import { UPLOAD_CHUNK_BYTES } from "./attachmentUpload";
import { GraphProvider, MAX_PAGE_SIZE } from "./GraphProvider";
import { SenderStore } from "../senderStore";
import { GRAPH_BASE, GraphHttp } from "./http";

const server = setupServer();
beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const NOW = Date.parse("2026-10-18T12:00:00Z");

function setup(options: { personal?: boolean } = {}) {
  const graph = new FakeGraph();
  server.use(...graph.handlers());
  const settings = new MemoryStorage();
  /** A provider on the same mailbox, e.g. a fresh one after a reload. */
  const another = () =>
    new GraphProvider(
      new GraphHttp({
        auth: new StaticAuthSession(),
        sleep: () => Promise.resolve(),
      }),
      {
        senders: new SenderStore(settings, "test"),
        now: () => NOW,
        ...options,
      },
    );
  return { graph, provider: another(), settings, another };
}

const id = asMessageId;
const box = asMailboxId;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("GraphProvider mailboxes", () => {
  it("maps folders with roles, nests them, hides Outlook's own and adds the views", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", isRead: false });
    const mailboxes = await provider.listMailboxes();
    expect(mailboxes.map((m) => [m.name, m.role ?? null])).toEqual([
      ["Inbox", "inbox"],
      ["Drafts", "drafts"],
      ["Sent Items", "sent"],
      ["Deleted Items", "trash"],
      ["Junk Email", "junk"],
      ["Archive", "archive"],
      ["Flagged", "flagged"],
      ["Scheduled", "scheduled"],
      ["Back from snooze", null],
      ["All mail", "all"],
      ["Projects", null],
      ["Clients", null],
      ["Focused", null],
      ["Other", null],
    ]);
    const byName = (name: string) => mailboxes.find((m) => m.name === name);
    expect(byName("Clients")?.parentId).toBe("projects-id");
    expect(byName("Projects")?.parentId).toBeUndefined();
    expect(byName("Inbox")).toMatchObject({
      kind: "folder",
      assignable: true,
      counts: { unread: 1, total: 1 },
    });
    expect(byName("Sent Items")?.assignable).toBe(false);
    expect(byName("All mail")).toMatchObject({ kind: "view", hidden: true });
    // Well-known names are resolved once, batched.
    await provider.listMailboxes();
    expect(graph.requests("GET", /^me\/mailFolders\/inbox$/)).toHaveLength(1);
    expect(graph.requests("GET", /^me\/mailFolders\/inbox$/)[0]?.batched).toBe(
      true,
    );
  });

  it("asks for immutable ids in every request", async () => {
    const { graph, provider } = setup();
    await provider.listMailboxes();
    expect(graph.seen.length).toBeGreaterThan(0);
    for (const request of graph.seen)
      expect(request.prefer).toContain('IdType="ImmutableId"');
  });
});

describe("GraphProvider listing", () => {
  it("lists a folder newest first, page by page, and oldest first", async () => {
    const { graph, provider } = setup();
    for (const [n, day] of [
      ["one", 1],
      ["two", 2],
      ["three", 3],
    ] as const)
      graph.add({
        id: n,
        receivedDateTime: `2026-10-0${String(day)}T10:00:00Z`,
      });
    const first = await provider.listMessages({
      mailboxId: box("inbox-id"),
      limit: 2,
    });
    expect(first.items.map((m) => m.id)).toEqual(["three", "two"]);
    expect(first.nextCursor).toBeDefined();
    const second = await provider.listMessages({
      mailboxId: box("inbox-id"),
      limit: 2,
      ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
    });
    expect(second.items.map((m) => m.id)).toEqual(["one"]);
    expect(second.nextCursor).toBeUndefined();

    const oldest = await provider.listMessages({
      mailboxId: box("inbox-id"),
      order: "oldest",
      limit: 5,
    });
    expect(oldest.items.map((m) => m.id)).toEqual(["one", "two", "three"]);
  });

  it("maps a row: sender, flags, folder and preview", async () => {
    const { graph, provider } = setup();
    graph.add({
      id: "a",
      subject: "Hello",
      bodyPreview: "Hi  there\n",
      isRead: true,
      flag: { flagStatus: "flagged" },
      hasAttachments: true,
      conversationId: "conv-1",
    });
    const { items } = await provider.listMessages({
      mailboxId: box("inbox-id"),
      limit: 10,
    });
    expect(items[0]).toMatchObject({
      id: "a",
      threadId: "conv-1",
      mailboxIds: ["inbox-id"],
      from: { name: "Anna", address: "anna@example.com" },
      subject: "Hello",
      snippet: "Hi there",
      flags: { seen: true, flagged: true },
      hasAttachments: true,
    });
  });

  it("searches a folder, oldest first too, and everywhere except Deleted Items and Junk", async () => {
    const { graph, provider } = setup();
    graph.add({
      id: "a",
      subject: "Invoice 1",
      receivedDateTime: "2026-10-01T10:00:00Z",
    });
    graph.add({
      id: "b",
      subject: "Invoice 2",
      receivedDateTime: "2026-10-02T10:00:00Z",
    });
    graph.add({ id: "c", subject: "Invoice 3" }, "deleteditems");
    graph.add({ id: "d", subject: "Lunch" });
    const inFolder = await provider.listMessages({
      mailboxId: box("inbox-id"),
      search: "invoice",
      limit: 10,
    });
    expect(inFolder.items.map((m) => m.id)).toEqual(["b", "a"]);
    expect(
      graph
        .requests("GET", /^me\/mailFolders\/inbox-id\/messages$/)[0]
        ?.query.get("$search"),
    ).toBe('"invoice"');

    const oldest = await provider.listMessages({
      mailboxId: box("inbox-id"),
      search: "invoice",
      order: "oldest",
      limit: 1,
    });
    expect(oldest.items.map((m) => m.id)).toEqual(["a"]);
    const next = await provider.listMessages({
      mailboxId: box("inbox-id"),
      search: "invoice",
      order: "oldest",
      limit: 1,
      ...(oldest.nextCursor ? { cursor: oldest.nextCursor } : {}),
    });
    expect(next.items.map((m) => m.id)).toEqual(["b"]);

    const everywhere = await provider.listMessages({
      mailboxId: ALL_VIEW_ID,
      search: "invoice",
      limit: 10,
    });
    expect(everywhere.items.map((m) => m.id).sort()).toEqual(["a", "b"]);
  });

  it("shows flagged mail of every folder in the Flagged view", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", flag: { flagStatus: "flagged" } });
    graph.add({ id: "b", flag: { flagStatus: "flagged" } }, "projects-id");
    graph.add({ id: "c" });
    const { items } = await provider.listMessages({
      mailboxId: FLAGGED_VIEW_ID,
      limit: 10,
    });
    expect(items.map((m) => m.id).sort()).toEqual(["a", "b"]);
    expect(
      graph.requests("GET", /^me\/messages$/)[0]?.query.get("$filter"),
    ).toBe(
      "receivedDateTime ge 1900-01-01T00:00:00Z and flag/flagStatus eq 'flagged'",
    );
  });
});

describe("GraphProvider messages", () => {
  it("reads a whole message with attachments, inline images and unsubscribe", async () => {
    const { graph, provider } = setup();
    graph.add({
      id: "a",
      body: { contentType: "html", content: '<img src="cid:logo">' },
      ccRecipients: [{ emailAddress: { address: "cc@example.com" } }],
      internetMessageHeaders: [
        { name: "List-Unsubscribe", value: "<https://news.example/u>" },
        { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
        { name: "References", value: "<x@example.com> <y@example.com>" },
      ],
      attachments: [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "att-1",
          name: "report.pdf",
          contentType: "application/pdf",
          size: 1234,
          isInline: false,
          bytes: "%PDF",
        },
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "att-2",
          name: "logo.png",
          contentType: "image/png",
          size: 10,
          isInline: true,
          contentId: "logo",
        },
        {
          "@odata.type": "#microsoft.graph.itemAttachment",
          id: "att-3",
          name: "Forwarded",
          size: 99,
        },
        {
          "@odata.type": "#microsoft.graph.referenceAttachment",
          id: "att-4",
          name: "Cloud link",
        },
      ],
    });
    const message = await provider.getMessage(id("a"));
    expect(message.body).toEqual({ html: '<img src="cid:logo">' });
    expect(message.cc).toEqual([{ address: "cc@example.com" }]);
    expect(message.internetMessageId).toBe("<a@example.com>");
    expect(message.references).toEqual(["<x@example.com>", "<y@example.com>"]);
    expect(message.unsubscribe).toEqual({
      oneClick: "https://news.example/u",
      page: "https://news.example/u",
    });
    expect(message.attachments).toEqual([
      {
        id: "att-1",
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: 1234,
      },
      {
        id: "att-2",
        filename: "logo.png",
        mimeType: "image/png",
        size: 10,
        contentId: "logo",
      },
      {
        id: "att-3",
        filename: "Forwarded.eml",
        mimeType: "message/rfc822",
        size: 99,
      },
    ]);
    const bytes = await provider.getAttachment(
      id("a"),
      asAttachmentId("att-1"),
    );
    expect(await bytes.text()).toBe("%PDF");
  });

  it("moves for archive, trash, spam and back, batched", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    graph.add({ id: "b" }, "projects-id");
    const folderOf = (m: string) =>
      graph.messages.find((message) => message.id === m)?.parentFolderId;

    await provider.archive([id("a")]);
    expect(folderOf("a")).toBe("archive-id");
    await provider.unarchive([id("a")]);
    expect(folderOf("a")).toBe("inbox-id");
    await provider.trash([id("a"), id("b")]);
    expect([folderOf("a"), folderOf("b")]).toEqual(["trash-id", "trash-id"]);
    await provider.untrash([id("a")]);
    expect(folderOf("a")).toBe("inbox-id");
    await provider.reportSpam([id("a")]);
    expect(folderOf("a")).toBe("junk-id");
    await provider.notSpam([id("a")]);
    expect(folderOf("a")).toBe("inbox-id");
    await provider.move([id("b")], {
      from: box("trash-id"),
      to: box("projects-id"),
    });
    expect(folderOf("b")).toBe("projects-id");
    expect(
      graph.requests("POST", /\/move$/).every((request) => request.batched),
    ).toBe(true);

    const error = await failure(
      provider.move([id("a")], { from: box("inbox-id"), to: FLAGGED_VIEW_ID }),
    );
    expect(isMailError(error) && error.reason).toBe("notAFolder");
  });

  it("explains a missing Archive folder", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    graph.folders.splice(
      graph.folders.findIndex((f) => f.id === "archive-id"),
      1,
    );
    delete graph.wellKnown.archive;
    const error = await failure(provider.archive([id("a")]));
    expect(isMailError(error) && error.reason).toBe("noArchiveFolder");
  });

  it("sets read and flag state", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    await provider.setFlags([id("a")], { seen: true, flagged: true });
    expect(graph.messages[0]).toMatchObject({
      isRead: true,
      flag: { flagStatus: "flagged" },
    });
    await provider.setFlags([id("a")], { flagged: false });
    expect(graph.messages[0]?.flag).toEqual({ flagStatus: "notFlagged" });
    expect(graph.messages[0]?.isRead).toBe(true);
  });

  it("deletes forever and empties only Deleted Items and Junk", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" }, "deleteditems");
    graph.add({ id: "b" }, "deleteditems");
    graph.add({ id: "c" });
    await provider.deleteForever([id("c")]);
    expect(graph.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(await provider.emptyMailbox(box("trash-id"))).toEqual({
      deleted: 2,
      folders: 0,
    });
    expect(graph.messages).toEqual([]);
    graph.add({ id: "d" }, "junkemail");
    expect(await provider.emptyMailbox(box("junk-id"))).toEqual({ deleted: 1 });
    const error = await failure(provider.emptyMailbox(box("inbox-id")));
    expect(isMailError(error) && error.reason).toBe("onlyTrashSpam");
  });
});

describe("GraphProvider emptying Deleted Items", () => {
  it("deletes the folders in it too, with their mail", async () => {
    const { graph, provider } = setup();
    graph.addFolder("old-id", "Old", "trash-id");
    graph.addFolder("older-id", "Older", "old-id");
    graph.addFolder("empty-id", "Empty", "trash-id");
    graph.add({ id: "a" }, "deleteditems");
    graph.add({ id: "b" }, "old-id");
    graph.add({ id: "c" }, "older-id");
    graph.add({ id: "kept" }, "projects-id");
    expect(await provider.emptyMailbox(box("trash-id"))).toEqual({
      deleted: 1,
      folders: 3,
    });
    expect(graph.messages.map((m) => m.id)).toEqual(["kept"]);
    const left = graph.folders.map((folder) => folder.id);
    expect(left).toContain("trash-id");
    expect(left).toContain("clients-id");
    expect(left).not.toContain("old-id");
    expect(left).not.toContain("older-id");
    expect(left).not.toContain("empty-id");
  });
});

describe("GraphProvider archiving without an Archive folder", () => {
  it("only says so when the folder is what's missing", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    // Deleted on the phone meanwhile.
    const gone = await failure(provider.archive([id("gone")]));
    expect(gone).toMatchObject({ code: "not-found" });
    expect(isMailError(gone) && gone.reason).not.toBe("noArchiveFolder");

    delete graph.wellKnown.archive;
    graph.folders.splice(
      graph.folders.findIndex((folder) => folder.id === "archive-id"),
      1,
    );
    graph.failures.set("POST me/messages/a/move", 404);
    const without = await failure(provider.archive([id("a")]));
    expect(isMailError(without) && without.reason).toBe("noArchiveFolder");
  });
});

describe("GraphProvider paging by date", () => {
  const minute = (n: number) =>
    `2026-10-18T10:${String(n).padStart(2, "0")}:00Z`;
  const inbox = box("inbox-id");

  /** Every row from here on, page by page. */
  async function rest(
    provider: GraphProvider,
    query: Omit<ListMessagesQuery, "limit">,
    limit = 2,
  ) {
    const rows: string[] = [];
    let { cursor } = query;
    do {
      const page = await provider.listMessages({
        ...query,
        limit,
        ...(cursor ? { cursor } : {}),
      });
      rows.push(...page.items.map((message) => message.id));
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return rows;
  }

  it("skips nothing after rows left the list, and repeats nothing after new mail", async () => {
    const { graph, provider } = setup();
    for (let n = 1; n <= 6; n++)
      graph.add({ id: `m${String(n)}`, receivedDateTime: minute(n) });
    for (const order of ["newest", "oldest"] as const) {
      const first = await provider.listMessages({
        mailboxId: inbox,
        order,
        limit: 2,
      });
      const [one, two] = first.items.map((message) => message.id);
      expect([one, two]).toEqual(
        order === "newest" ? ["m6", "m5"] : ["m1", "m2"],
      );
      // Archived from the first page, and new mail came in.
      await provider.archive([id(String(one)), id(String(two))]);
      const late = `late-${order}`;
      graph.add({ id: late, receivedDateTime: minute(30) });
      expect(
        await rest(provider, {
          mailboxId: inbox,
          order,
          ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
        }),
      ).toEqual(
        order === "newest"
          ? ["m4", "m3", "m2", "m1"]
          : ["m3", "m4", "m5", "m6", "late-newest", late],
      );
      await provider.unarchive([id(String(one)), id(String(two))]);
    }
  });

  it("shows every message of one second once, however many there are", async () => {
    const { graph, provider } = setup();
    const names = Array.from({ length: 7 }, (_, n) => `same${String(n)}`);
    graph.add({ id: "older", receivedDateTime: minute(1) });
    for (const name of names)
      graph.add({ id: name, receivedDateTime: minute(5) });
    graph.add({ id: "newer", receivedDateTime: minute(9) });
    for (const order of ["newest", "oldest"] as const) {
      const rows = await rest(provider, { mailboxId: inbox, order });
      expect(rows).toHaveLength(9);
      expect([...rows].sort()).toEqual(["newer", "older", ...names].sort());
    }
  });

  it("pages views with their own condition, and conversations", async () => {
    const { graph, provider } = setup();
    for (let n = 1; n <= 5; n++)
      graph.add({
        id: `f${String(n)}`,
        conversationId: `t${String(n)}`,
        receivedDateTime: minute(n),
        flag: { flagStatus: n === 3 ? "notFlagged" : "flagged" },
      });
    expect(
      await rest(provider, { mailboxId: FLAGGED_VIEW_ID, order: "newest" }),
    ).toEqual(["f5", "f4", "f2", "f1"]);

    const first = await provider.listThreads({ mailboxId: inbox, limit: 2 });
    expect(first.items.map((thread) => thread.id)).toEqual(["t5", "t4"]);
    await provider.archive([id("f5"), id("f4")]);
    const second = await provider.listThreads({
      mailboxId: inbox,
      limit: 2,
      ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
    });
    expect(second.items.map((thread) => thread.id).slice(0, 2)).toEqual([
      "t3",
      "t2",
    ]);
  });
});

describe("GraphProvider.getRawMessage", () => {
  it("reads the MIME source with $value", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", mime: "Subject: Hi\r\n\r\nBody\r\n" });
    const bytes = await provider.getRawMessage(id("a"));
    expect(new TextDecoder().decode(bytes)).toBe("Subject: Hi\r\n\r\nBody\r\n");
  });

  it("says when the message is gone", async () => {
    const { provider } = setup();
    expect(await failure(provider.getRawMessage(id("gone")))).toMatchObject({
      code: "not-found",
    });
  });
});

describe("GraphProvider.markAllRead", () => {
  const unread = (graph: FakeGraph) =>
    graph.messages
      .filter((message) => message.isRead === false)
      .map((message) => message.id)
      .sort();

  it("marks the unread mail of a folder read, batched, and returns its ids", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    graph.add({ id: "b", isRead: true });
    graph.add({ id: "c" });
    graph.add({ id: "p" }, "projects-id");
    const ids = await provider.markAllRead(box("inbox-id"));
    expect([...ids].sort()).toEqual(["a", "c"]);
    expect(unread(graph)).toEqual(["p"]);
    const [list] = graph.requests(
      "GET",
      /^me\/mailFolders\/inbox-id\/messages$/,
    );
    expect(list?.query.get("$filter")).toBe("isRead eq false");
    const patches = graph.requests("PATCH", /^me\/messages\//);
    expect(patches.map((request) => request.body)).toEqual([
      { isRead: true },
      { isRead: true },
    ]);
    expect(patches.every((request) => request.batched)).toBe(true);
  });

  it("lists every page before changing anything", async () => {
    const { graph, provider } = setup();
    for (let n = 0; n <= MAX_PAGE_SIZE; n++) graph.add({ id: `m${String(n)}` });
    const ids = await provider.markAllRead(box("inbox-id"));
    expect(ids).toHaveLength(MAX_PAGE_SIZE + 1);
    expect(unread(graph)).toEqual([]);
    expect(
      graph.requests("GET", /^me\/mailFolders\/inbox-id\/messages$/),
    ).toHaveLength(2);
  });

  it("leaves out Deleted Items, Junk and Outlook's own folders in views", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "inbox" });
    graph.add({ id: "projects" }, "projects-id");
    graph.add({ id: "trash" }, "deleteditems");
    graph.add({ id: "junk" }, "junkemail");
    graph.add({ id: "history" }, "conversationhistory");
    const ids = await provider.markAllRead(ALL_VIEW_ID);
    expect([...ids].sort()).toEqual(["inbox", "projects"]);
    expect(unread(graph)).toEqual(["history", "junk", "trash"]);
  });

  it("marks only what the Flagged view or a category lists", async () => {
    const { graph, provider } = setup();
    const flagged = { flag: { flagStatus: "flagged" } } as const;
    graph.add({ id: "flagged", ...flagged }, "archive");
    graph.add({ id: "flagged-trash", ...flagged }, "deleteditems");
    graph.add({ id: "team", categories: ["Team"] }, "projects-id");
    graph.add({ id: "team-junk", categories: ["Team"] }, "junkemail");
    graph.add({ id: "plain" });

    expect(await provider.markAllRead(FLAGGED_VIEW_ID)).toEqual(["flagged"]);
    expect(
      graph
        .requests("GET", /^me\/messages$/)
        .at(-1)
        ?.query.get("$filter"),
    ).toBe("isRead eq false and flag/flagStatus eq 'flagged'");
    expect(await provider.markAllRead(categoryId("Team"))).toEqual(["team"]);
    expect(unread(graph)).toEqual(["flagged-trash", "plain", "team-junk"]);
  });

  it("refuses the categories' group", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    const error = await failure(provider.markAllRead(CATEGORIES_GROUP_ID));
    expect(isMailError(error) && error.reason).toBe("notAFolder");
    expect(unread(graph)).toEqual(["a"]);
  });
});

describe("GraphProvider drafts", () => {
  const file = (
    name: string,
    content: string,
    extra: Partial<OutgoingAttachment> = {},
  ): OutgoingAttachment => ({
    id: `local-${name}`,
    filename: name,
    mimeType: "text/plain",
    size: content.length,
    content: new Blob([content]),
    ...extra,
  });
  const base = {
    to: [{ name: "Anna", address: "anna@example.com" }],
    cc: [],
    bcc: [{ address: "secret@example.com" }],
    subject: "Plans",
    html: "<p>Hi</p>",
    text: "Hi",
    attachments: [],
  };

  it("creates, updates and sends a new mail, uploading each file once", async () => {
    const { graph, provider } = setup();
    const notes = file("notes.txt", "notes");
    const logo = file("logo.png", "png", {
      mimeType: "image/png",
      contentId: "logo1",
    });
    const saved = await provider.saveDraft({
      ...base,
      attachments: [notes, logo],
    });
    expect(saved.id).toBe(saved.messageId);
    const draft = graph.messages.find((m) => m.id === saved.id);
    expect(draft).toMatchObject({
      subject: "Plans",
      isDraft: true,
      parentFolderId: "drafts-id",
      body: { contentType: "html", content: "<p>Hi</p>" },
      bccRecipients: [{ emailAddress: { address: "secret@example.com" } }],
    });
    expect(
      draft?.attachments?.map((a) => [a.name, a.isInline, a.contentId]),
    ).toEqual([
      ["notes.txt", false, undefined],
      ["logo.png", true, "logo1"],
    ]);

    // Saving again changes the text and keeps the files without uploading them again.
    await provider.saveDraft({
      ...base,
      id: saved.id,
      subject: "Plans v2",
      attachments: [notes],
    });
    expect(graph.requests("POST", /\/attachments$/)).toHaveLength(2);
    expect(draft?.subject).toBe("Plans v2");
    expect(draft?.attachments?.map((a) => a.name)).toEqual(["notes.txt"]);

    await provider.sendDraft({ ...base, id: saved.id, attachments: [notes] });
    expect(draft).toMatchObject({ isDraft: false, parentFolderId: "sent-id" });
    expect(graph.requests("POST", /\/send$/)[0]?.body).toBeUndefined();
  });

  it("keeps a OneDrive link in a draft that action0 can't show", async () => {
    const { graph, provider } = setup();
    const notes = file("notes.txt", "notes");
    const saved = await provider.saveDraft({ ...base, attachments: [notes] });
    const draft = graph.messages.find((m) => m.id === saved.id);
    draft?.attachments?.push({
      "@odata.type": "#microsoft.graph.referenceAttachment",
      id: "link-1",
      name: "Budget.xlsx",
    });
    await provider.saveDraft({ ...base, id: saved.id, attachments: [] });
    expect(draft?.attachments?.map((a) => a.name)).toEqual(["Budget.xlsx"]);
    await provider.sendDraft({ ...base, id: saved.id });
    expect(draft?.attachments?.map((a) => a.name)).toEqual(["Budget.xlsx"]);
  });

  it("sends from another address with its Reply-To, and says when Outlook refuses it", async () => {
    const { graph, provider } = setup();
    const alias = {
      ...base,
      from: { name: "Shop", address: "shop@contoso.com" },
      replyTo: [{ address: "desk@contoso.com" }],
    };
    const saved = await provider.saveDraft(alias);
    expect(graph.messages.find((m) => m.id === saved.id)).toMatchObject({
      from: { emailAddress: { name: "Shop", address: "shop@contoso.com" } },
      replyTo: [{ emailAddress: { address: "desk@contoso.com" } }],
    });
    // Back to the own address: Reply-To goes.
    await provider.saveDraft({
      ...base,
      id: saved.id,
      from: { address: "max@contoso.com" },
    });
    expect(graph.messages.find((m) => m.id === saved.id)?.replyTo).toEqual([]);

    graph.failures.set(`POST me/messages/${saved.id}/send`, {
      status: 403,
      code: "ErrorSendAsDenied",
    });
    const error = await failure(provider.sendDraft({ ...alias, id: saved.id }));
    expect(isMailError(error) && error.reason).toBe("sendAsDenied");
    expect(isMailError(error) && error.params).toEqual({
      address: "shop@contoso.com",
    });
  });

  it("starts a reply from Outlook's createReply, so it stays in the conversation", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "orig", subject: "Question" });
    const saved = await provider.saveDraft({
      ...base,
      subject: "Re: Question",
      threading: {
        inReplyTo: "<orig@example.com>",
        references: ["<orig@example.com>"],
      },
    });
    expect(
      graph.requests("POST", /^me\/messages\/orig\/createReply$/),
    ).toHaveLength(1);
    const draft = await provider.getDraft(saved.id);
    expect(draft).toMatchObject({
      subject: "Re: Question",
      html: "<p>Hi</p>",
      to: [{ name: "Anna", address: "anna@example.com" }],
      bcc: [{ address: "secret@example.com" }],
      threading: { inReplyTo: "<orig@example.com>" },
    });
    expect(await provider.draftIdOf(saved.messageId)).toBe(saved.id);
    expect(await provider.draftIdOf(id("orig"))).toBeUndefined();
  });

  it("uploads big files in chunks through an upload session, without the token", async () => {
    const { graph, provider } = setup();
    // Two chunks: the attachment exists only once the last one arrived.
    const big = file("video.bin", "x".repeat(UPLOAD_CHUNK_BYTES + 10));
    const saved = await provider.saveDraft({ ...base, attachments: [big] });
    const draft = graph.messages.find((m) => m.id === saved.id);
    expect(draft?.attachments?.map((a) => [a.name, a.size])).toEqual([
      ["video.bin", UPLOAD_CHUNK_BYTES + 10],
    ]);
    await provider.saveDraft({ ...base, id: saved.id, attachments: [big] });
    expect(
      graph.requests("POST", /\/attachments\/createUploadSession$/),
    ).toHaveLength(1);
  });

  it("says whether the upload server didn't answer or the connection dropped", async () => {
    const { graph, provider } = setup();
    const big = file("video.bin", "x".repeat(UPLOAD_CHUNK_BYTES + 10));
    graph.failUploadAt = 0;
    const blocked = await failure(
      provider.saveDraft({ ...base, attachments: [big] }),
    );
    expect(isMailError(blocked) && blocked.reason).toBe(
      "attachmentUploadBlocked",
    );
    graph.failUploadAt = UPLOAD_CHUNK_BYTES;
    const dropped = await failure(
      provider.saveDraft({ ...base, attachments: [big] }),
    );
    expect(isMailError(dropped) && dropped.reason).toBe(
      "attachmentUploadInterrupted",
    );
    expect(isMailError(dropped) && dropped.params).toEqual({
      name: "video.bin",
    });
  });

  it("goes on with the draft whose file couldn't be uploaded, instead of making another", async () => {
    const { graph, provider } = setup();
    const big = file("video.bin", "x".repeat(UPLOAD_CHUNK_BYTES + 10));
    graph.failUploadAt = 0;
    const blocked = await failure(
      provider.saveDraft({ ...base, attachments: [big] }),
    );
    const drafts = () => graph.messages.filter((m) => m.isDraft);
    expect(drafts()).toHaveLength(1);
    expect(isMailError(blocked) && blocked.draft?.id).toBe(drafts()[0]?.id);
    expect(isMailError(blocked) && blocked.params.name).toBe("video.bin");
  });

  it("goes on with a reply Outlook started, whose text didn't get in", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "orig", subject: "Question" });
    const reply = {
      ...base,
      threading: {
        inReplyTo: "<orig@example.com>",
        references: ["<orig@example.com>"],
      },
    };
    graph.failures.set("PATCH me/messages/draft-1", 400);
    const unfilled = await failure(provider.saveDraft(reply));
    expect(isMailError(unfilled) && unfilled.draft?.id).toBe("draft-1");
    // An existing draft is known anyway.
    graph.failures.set("PATCH me/messages/draft-1", 400);
    const again = await failure(
      provider.saveDraft({ ...reply, id: asDraftId("draft-1") }),
    );
    expect(isMailError(again) && again.draft).toBeUndefined();
  });

  it("forwards keep files of the original: fetched, then uploaded", async () => {
    const { graph, provider } = setup();
    graph.add({
      id: "orig",
      attachments: [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "att-9",
          name: "plan.txt",
          contentType: "text/plain",
          size: 4,
          bytes: "plan",
        },
      ],
    });
    const saved = await provider.saveDraft({
      ...base,
      attachments: [
        {
          id: "orig/att-9",
          filename: "plan.txt",
          mimeType: "text/plain",
          size: 4,
          source: {
            messageId: id("orig"),
            attachmentId: asAttachmentId("att-9"),
          },
        },
      ],
    });
    const draft = graph.messages.find((m) => m.id === saved.id);
    expect(draft?.attachments?.map((a) => a.bytes)).toEqual(["plan"]);
  });

  it("creates forwards as Outlook's forwards, reusing the original's attachments", async () => {
    const { graph, provider } = setup();
    graph.add({
      id: "orig",
      internetMessageId: "<orig@example.com>",
      attachments: [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "att-9",
          name: "plan.txt",
          contentType: "text/plain",
          size: 4,
          bytes: "plan",
        },
      ],
    });
    const plan = {
      id: "orig/att-9",
      filename: "plan.txt",
      mimeType: "text/plain",
      size: 4,
      source: { messageId: id("orig"), attachmentId: asAttachmentId("att-9") },
    };
    const threading = {
      inReplyTo: "<orig@example.com>",
      references: ["<orig@example.com>"],
      forward: true as const,
    };
    const saved = await provider.saveDraft({
      ...base,
      subject: "Fwd: plan",
      threading,
      attachments: [plan],
    });
    expect(graph.requests("POST", /\/orig\/createForward$/)).toHaveLength(1);
    expect(graph.requests("POST", /\/createReply$/)).toHaveLength(0);
    // The copy Outlook made is kept; nothing is uploaded.
    expect(graph.requests("POST", /\/attachments$/)).toHaveLength(0);
    const draft = graph.messages.find((m) => m.id === saved.id);
    expect(draft?.attachments?.map((a) => a.bytes)).toEqual(["plan"]);
    expect(draft?.subject).toBe("Fwd: plan");

    // Removing the file in the composer removes the copy.
    await provider.saveDraft({
      ...base,
      id: asDraftId(saved.id),
      subject: "Fwd: plan",
      threading,
      attachments: [],
    });
    expect(
      graph.messages.find((m) => m.id === saved.id)?.attachments ?? [],
    ).toEqual([]);
  });

  it("deletes drafts", async () => {
    const { graph, provider } = setup();
    const saved = await provider.saveDraft(base);
    await provider.deleteDraft(asDraftId(saved.id));
    expect(graph.messages).toEqual([]);
  });
});

describe("GraphProvider Send later", () => {
  const draft = {
    to: [{ name: "Anna", address: "anna@example.com" }],
    cc: [],
    bcc: [],
    subject: "Later",
    html: "<p>Hi</p>",
    text: "Hi",
    attachments: [],
  };
  const schedule = { sendAt: new Date("2026-11-03T07:00:00Z"), by: "dev1" };
  const scheduled = { mailboxId: box("view:scheduled"), limit: 50 };

  it("lets Exchange hold a work account's mail, and takes it back into Drafts", async () => {
    const { graph, provider } = setup();
    expect(provider.capabilities.scheduling).toBe("held");
    const { id } = await provider.saveDraft(draft);
    const { messageId } = await provider.scheduleDraft(
      { ...draft, id },
      schedule,
    );
    const held = graph.messages.find((m) => m.id === messageId);
    expect(held).toMatchObject({ parentFolderId: "outbox-id", isDraft: false });
    expect(held?.singleValueExtendedProperties).toEqual([
      { id: "SystemTime 0x3FEF", value: "2026-11-03T07:00:00.000Z" },
    ]);
    const { items } = await provider.listMessages(scheduled);
    expect(items.map((m) => [m.id, m.subject, m.sendAt])).toEqual([
      [messageId, "Later", "2026-11-03T07:00:00.000Z"],
    ]);

    // Exchange can't change a held mail: a copy goes into Drafts, the held one goes.
    const back = await provider.unscheduleDraft(messageId);
    expect(back.id).not.toBe(messageId);
    expect(graph.messages.find((m) => m.id === messageId)).toBeUndefined();
    expect(graph.messages.find((m) => m.id === back.id)).toMatchObject({
      subject: "Later",
      parentFolderId: "drafts-id",
      isDraft: true,
    });
    expect((await provider.listMessages(scheduled)).items).toEqual([]);
  });

  it("keeps a personal account's time on the draft until it's sent", async () => {
    const { graph, provider } = setup({ personal: true });
    expect(provider.capabilities.scheduling).toBe("drafts");
    const { id } = await provider.saveDraft(draft);
    await provider.scheduleDraft({ ...draft, id }, schedule);
    const saved = graph.messages.find((m) => m.id === id);
    expect(saved).toMatchObject({ parentFolderId: "drafts-id", isDraft: true });
    const { items } = await provider.listMessages(scheduled);
    expect(items.map((m) => [m.id, m.sendAt, m.scheduledBy])).toEqual([
      [id, "2026-11-03T07:00:00.000Z", "dev1"],
    ]);
    expect((await provider.getDraft(id)).schedule).toEqual(schedule);

    // It's due, but the server is busy: still scheduled (by nobody in
    // particular, so the device's id never goes along with the mail).
    graph.failures.set(`POST me/messages/${id}/send`, 400);
    await failure(provider.sendDraft({ ...draft, id, schedule }));
    expect((await provider.getDraft(id)).schedule).toEqual({
      ...schedule,
      by: "",
    });

    await provider.sendDraft({ ...draft, id, schedule });
    expect(saved).toMatchObject({ parentFolderId: "sent-id", isDraft: false });
    expect((await provider.listMessages(scheduled)).items).toEqual([]);

    // Sent for another reason than its time: without it.
    const other = await provider.saveDraft({ ...draft, schedule });
    await provider.sendDraft({ ...draft, id: other.id });
    expect(
      graph.messages.find((m) => m.id === other.id)
        ?.singleValueExtendedProperties?.[0]?.value,
    ).toBe("");
  });
});

describe("GraphProvider Focused Inbox", () => {
  it("lists Focused and Other with their counts, and moves mail between them", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", isRead: false });
    graph.add({ id: "b", isRead: false, inferenceClassification: "other" });
    graph.add({ id: "c", isRead: true, inferenceClassification: "other" });
    const mailboxes = await provider.listMailboxes();
    expect(provider.capabilities.focusedInbox).toBe(true);
    expect(mailboxes.find((m) => m.standard === "focused")).toMatchObject({
      id: FOCUSED_VIEW_ID,
      kind: "view",
      hidden: true,
      parentId: "inbox-id",
      counts: { unread: 1, total: 1 },
    });
    expect(mailboxes.find((m) => m.standard === "other")).toMatchObject({
      id: OTHER_VIEW_ID,
      counts: { unread: 1, total: 2 },
    });
    const listed = async (mailboxId: typeof FOCUSED_VIEW_ID) =>
      (await provider.listMessages({ mailboxId, limit: 10 })).items
        .map((m) => `${m.id}:${m.focus ?? "?"}`)
        .sort();
    expect(await listed(FOCUSED_VIEW_ID)).toEqual(["a:?"]);
    expect(await listed(OTHER_VIEW_ID)).toEqual(["b:other", "c:other"]);

    await provider.setFocus([id("a")], "other");
    expect(graph.messages.find((m) => m.id === "a")).toMatchObject({
      inferenceClassification: "other",
    });
    expect(await listed(OTHER_VIEW_ID)).toEqual([
      "a:other",
      "b:other",
      "c:other",
    ]);
  });

  it("lists a conversation oldest first on the side of its newest Inbox message", async () => {
    const { graph, provider } = setup();
    const day = (n: number) => `2026-10-0${String(n)}T10:00:00Z`;
    const add = (
      name: string,
      conversationId: string,
      n: number,
      inferenceClassification: "focused" | "other",
      folder?: string,
    ) =>
      graph.add(
        {
          id: name,
          conversationId,
          receivedDateTime: day(n),
          inferenceClassification,
        },
        folder,
      );
    add("a1", "to-focused", 1, "other");
    add("a2", "to-focused", 4, "focused");
    add("b1", "to-other", 2, "focused");
    add("b2", "to-other", 3, "other");
    // Archived: doesn't say where the Inbox's conversation is.
    add("b3", "to-other", 5, "focused", "archive");
    add("c1", "other-only", 1, "other");
    const listed = async (mailboxId: typeof FOCUSED_VIEW_ID) =>
      (
        await provider.listThreads({ mailboxId, order: "oldest", limit: 10 })
      ).items.map((thread) => thread.id);
    expect(await listed(FOCUSED_VIEW_ID)).toEqual(["to-focused"]);
    expect(await listed(OTHER_VIEW_ID)).toEqual(["other-only", "to-other"]);
  });

  it("keeps one sender rule per address, and removes it by its id", async () => {
    const { graph, provider } = setup();
    await provider.setFocusRule("news@contoso.example", "other");
    await provider.setFocusRule("News@contoso.example", "focused");
    expect(await provider.listFocusRules()).toEqual([
      { address: "News@contoso.example", focus: "focused" },
    ]);
    await provider.setFocusRule("news@contoso.example", null);
    expect(graph.overrides).toEqual([]);
  });
});

describe("GraphProvider snooze", () => {
  it("moves mail into action0's Snoozed folder with its time, and back into the Inbox", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", isRead: true });
    await provider.snooze([id("a")], new Date("2026-11-03T07:00:00Z"));
    const snoozedFolder = graph.folders.find(
      (folder) => folder.displayName === "Snoozed (action0)",
    );
    const message = graph.messages.find((m) => m.id === "a");
    expect(message?.parentFolderId).toBe(snoozedFolder?.id);
    expect(message?.singleValueExtendedProperties?.[0]?.value).toBe(
      "2026-11-03T07:00:00.000Z",
    );
    const mailboxes = await provider.listMailboxes();
    const snoozed = mailboxes.find((m) => m.role === "snoozed");
    expect(snoozed).toMatchObject({ name: "Snoozed", assignable: false });
    const { items } = await provider.listMessages({
      mailboxId: box(snoozed?.id ?? ""),
      limit: 10,
    });
    expect(items.map((m) => [m.id, m.snoozedUntil])).toEqual([
      ["a", "2026-11-03T07:00:00.000Z"],
    ]);

    await provider.unsnooze([id("a")], { to: null, back: true });
    expect(message).toMatchObject({
      parentFolderId: "inbox-id",
      isRead: false,
    });
    expect(message?.singleValueExtendedProperties?.[0]?.value).toBe("back");
    await provider.clearBackFromSnooze([id("a")]);
    expect(message?.singleValueExtendedProperties?.[0]?.value).toBe("");
  });

  const until = "2026-11-03T07:00:00.000Z";
  const snoozedFolder = (graph: FakeGraph) =>
    graph.folders.find((folder) => folder.displayName === "Snoozed (action0)")
      ?.id ?? "";

  it("finds the Snoozed folder another action0 made", async () => {
    const { graph, provider, another } = setup();
    graph.add({ id: "a" });
    graph.add({ id: "b" });
    await provider.snooze([id("a")], new Date(until));
    await another().snooze([id("b")], new Date(until));
    expect(graph.messages.map((m) => m.parentFolderId)).toEqual([
      snoozedFolder(graph),
      snoozedFolder(graph),
    ]);
  });

  it("knows the return time wherever it reads a message", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a", conversationId: "talk", subject: "Report" });
    const start = await provider.changesSince(undefined);
    await provider.snooze([id("a")], new Date(until));
    const next = await provider.changesSince(start.token);
    expect(
      next.changes.map(
        (change) => change.kind !== "removed" && change.message.snoozedUntil,
      ),
    ).toEqual([until]);
    expect((await provider.getMessage(id("a"))).snoozedUntil).toBe(until);
    expect(
      (await provider.getThread(asThreadId("talk"))).messages[0]?.snoozedUntil,
    ).toBe(until);
    const everywhere = { mailboxId: ALL_VIEW_ID, search: "report", limit: 10 };
    expect(
      (await provider.listThreads(everywhere)).items[0]?.messages[0]
        ?.snoozedUntil,
    ).toBe(until);
    expect(
      (await provider.listMessages({ ...everywhere, order: "oldest" })).items[0]
        ?.snoozedUntil,
    ).toBe(until);
  });

  it("still brings back mail that got stuck on its way", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "a" });
    await provider.snooze([id("a")], new Date(until));
    const mailboxId = box(snoozedFolder(graph));
    await provider.listMailboxes();
    const listed = async () =>
      (await provider.listMessages({ mailboxId, limit: 10 })).items.map((m) => [
        m.id,
        m.snoozedUntil,
        m.backFromSnooze,
      ]);

    // Marked, but not moved: that counts as due.
    graph.failures.set("POST me/messages/a/move", 400);
    await failure(provider.unsnooze([id("a")], { to: null, back: true }));
    expect(await listed()).toEqual([["a", undefined, true]]);
    await provider.unsnooze([id("a")], { to: null, back: true });
    expect(graph.messages[0]?.parentFolderId).toBe("inbox-id");

    // Taken out by the user: it keeps its time if that fails.
    await provider.snooze([id("a")], new Date(until));
    graph.failures.set("POST me/messages/a/move", 400);
    await failure(provider.unsnooze([id("a")], { to: null, back: false }));
    expect(await listed()).toEqual([["a", until, undefined]]);
  });
});

describe("GraphProvider live updates", () => {
  it("reports new, changed, moved and deleted mail between polls", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "old" });
    graph.add({ id: "gone" });
    const start = await provider.changesSince(undefined);
    expect(start).toMatchObject({ reset: false, changes: [] });

    graph.add({ id: "new", createdDateTime: "2026-10-18T12:00:30Z" });
    graph.change("old", { parentFolderId: "projects-id" });
    graph.remove("gone");
    const next = await provider.changesSince(start.token);
    expect(next.reset).toBe(false);
    const byId = new Map(
      next.changes.map((change) => [
        change.kind === "removed" ? change.id : change.message.id,
        change,
      ]),
    );
    expect(byId.get(id("new"))?.kind).toBe("added");
    const moved = byId.get(id("old"));
    expect(moved?.kind).toBe("updated");
    expect(moved?.kind === "updated" && moved.message.mailboxIds).toEqual([
      "projects-id",
    ]);
    expect(byId.get(id("gone"))?.kind).toBe("removed");

    // Nothing new: nothing reported.
    const quiet = await provider.changesSince(next.token);
    expect(quiet.changes).toEqual([]);
  });

  it("knows new mail from what it saw, not by this computer's clock", async () => {
    const { graph, provider } = setup();
    // The clock (NOW) is ahead of the server's times.
    graph.add({ id: "old", createdDateTime: "2026-10-18T09:00:00Z" });
    graph.add({ id: "last", createdDateTime: "2026-10-18T09:59:00Z" });
    const start = await provider.changesSince(undefined);

    graph.change("last", { isRead: true });
    graph.add({ id: "new", createdDateTime: "2026-10-18T10:00:00Z" });
    // Took its time to show up in the change list.
    graph.add({ id: "slow", createdDateTime: "2026-10-18T09:58:30Z" });
    const kinds = ({ changes }: ChangeSet) =>
      Object.fromEntries(
        changes.map((change) => [
          change.kind === "removed" ? change.id : change.message.id,
          change.kind,
        ]),
      );
    const next = await provider.changesSince(start.token);
    expect(kinds(next)).toEqual({
      last: "updated",
      new: "added",
      slow: "added",
    });
    // And seen once, they're known.
    graph.change("new", { isRead: true });
    graph.change("slow", { isRead: true });
    graph.change("old", { parentFolderId: "projects-id" });
    expect(kinds(await provider.changesSince(next.token))).toEqual({
      new: "updated",
      slow: "updated",
      old: "updated",
    });
  });

  it("isn't thrown off by a date in the future", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "imported", createdDateTime: "2031-01-01T00:00:00Z" });
    const start = await provider.changesSince(undefined);
    graph.add({ id: "new", createdDateTime: "2026-10-18T10:00:00Z" });
    const { changes } = await provider.changesSince(start.token);
    expect(changes.map((change) => change.kind)).toEqual(["added"]);
  });

  it("follows new folders and starts over on a token it can't read", async () => {
    const { graph, provider } = setup();
    const start = await provider.changesSince(undefined);
    graph.addFolder("travel-id", "Travel");
    const afterFolder = await provider.changesSince(start.token);
    graph.add(
      { id: "trip", createdDateTime: "2026-10-18T12:00:30Z" },
      "travel-id",
    );
    const afterMail = await provider.changesSince(afterFolder.token);
    expect(afterMail.changes.map((c) => c.kind)).toEqual(["added"]);

    const reset = await provider.changesSince(asSyncToken("nonsense"));
    expect(reset).toMatchObject({ reset: true, changes: [] });
  });
});

describe("GraphProvider folders", () => {
  it("creates, renames, moves and deletes folders", async () => {
    const { graph, provider } = setup();
    const created = await provider.createMailbox({
      name: " Travel ",
      parentId: box("inbox-id"),
    });
    expect(created).toMatchObject({
      name: "Travel",
      kind: "folder",
      parentId: "inbox-id",
    });
    const duplicate = await failure(
      provider.createMailbox({ name: "Travel", parentId: box("inbox-id") }),
    );
    expect(isMailError(duplicate) && duplicate.reason).toBe("folderExists");
    const empty = await failure(provider.createMailbox({ name: "  " }));
    expect(isMailError(empty) && empty.reason).toBe("folderNeedsName");

    const renamed = await provider.updateMailbox(created.id, { name: "Trips" });
    expect(renamed.name).toBe("Trips");
    const top = await provider.updateMailbox(created.id, { parentId: null });
    expect(top.parentId).toBeUndefined();

    await provider.deleteMailbox(created.id);
    expect(graph.folders.find((f) => f.id === created.id)?.parentFolderId).toBe(
      "trash-id",
    );
    // Deleting it again from Deleted Items deletes it for good.
    await provider.deleteMailbox(created.id);
    expect(graph.folders.find((f) => f.id === created.id)).toBeUndefined();

    const system = await failure(provider.deleteMailbox(box("inbox-id")));
    expect(isMailError(system) && system.reason).toBe("systemMailbox");
  });
});

describe("GraphProvider categories", () => {
  /** Two categories and three messages, one in Archive. */
  function withCategories() {
    const context = setup();
    const { graph } = context;
    graph.categories.push(
      { id: "c1", displayName: "Team", color: "preset7" },
      { id: "c2", displayName: "Bob's", color: "none" },
    );
    graph.add({ id: "a", categories: ["Team"], isRead: false });
    graph.add({
      id: "b",
      categories: ["Team", "Bob's"],
      isRead: true,
      receivedDateTime: "2026-10-18T11:00:00Z",
    });
    graph.add(
      {
        id: "c",
        categories: ["Team"],
        receivedDateTime: "2026-10-17T10:00:00Z",
      },
      "archive",
    );
    graph.add({ id: "d" });
    return context;
  }

  it("lists them as coloured labels in their own group, with unread counts", async () => {
    const { provider } = withCategories();
    const mailboxes = await provider.listMailboxes();
    const group = mailboxes.find((m) => m.standard === "categories");
    expect(group).toMatchObject({ kind: "view", selectable: false });
    const categories = mailboxes.filter((m) => m.parentId === group?.id);
    expect(
      categories.map((m) => [m.name, m.kind, m.color?.background ?? null]),
    ).toEqual([
      ["Bob's", "label", null],
      ["Team", "label", "#4cb4e7"],
    ]);
    expect(categories.map((m) => m.counts?.unread)).toEqual([0, 2]);
    expect(provider.capabilities.mailboxEditing.label).toMatchObject({
      rename: false,
      nest: false,
    });
  });

  it("does without them while the permission is missing", async () => {
    const { graph, provider } = withCategories();
    graph.failures.set("GET me/outlook/masterCategories", 403);
    const mailboxes = await provider.listMailboxes();
    expect(mailboxes.some((m) => m.standard === "categories")).toBe(false);
    expect(mailboxes.some((m) => m.role === "inbox")).toBe(true);
  });

  it("puts the folder first in a message's mailboxes, then its categories", async () => {
    const { provider } = withCategories();
    const team = (await provider.listMailboxes()).find(
      (m) => m.name === "Team",
    );
    const { items } = await provider.listMessages({
      mailboxId: box("inbox-id"),
      limit: 10,
    });
    expect(items.find((m) => m.id === "b")?.mailboxIds[0]).toBe("inbox-id");
    expect(items.find((m) => m.id === "b")?.mailboxIds).toContain(team?.id);
  });

  it("lists a category's mail from every folder, and searches inside it", async () => {
    const { provider } = withCategories();
    const mailboxes = await provider.listMailboxes();
    const team = mailboxes.find((m) => m.name === "Team");
    const bobs = mailboxes.find((m) => m.name === "Bob's");
    if (!team || !bobs) throw new Error("no categories");
    const all = await provider.listMessages({ mailboxId: team.id, limit: 10 });
    expect(all.items.map((m) => m.id)).toEqual(["b", "a", "c"]);
    // Quotes in names are escaped in the filter.
    const quoted = await provider.listMessages({
      mailboxId: bobs.id,
      limit: 10,
    });
    expect(quoted.items.map((m) => m.id)).toEqual(["b"]);
    const searched = await provider.listMessages({
      mailboxId: bobs.id,
      search: "a",
      limit: 10,
    });
    expect(searched.items.map((m) => m.id)).toEqual([]);
  });

  it("lists a category's conversations oldest first", async () => {
    const { graph, provider } = withCategories();
    // Outlook gives every message a conversation.
    for (const message of graph.messages)
      graph.change(message.id, { conversationId: `conv-${message.id}` });
    const team = (await provider.listMailboxes()).find(
      (m) => m.name === "Team",
    );
    if (!team) throw new Error("no category");
    const { items } = await provider.listThreads({
      mailboxId: team.id,
      order: "oldest",
      limit: 10,
    });
    expect(items.length).toBeGreaterThan(0);
  });

  it("adds and removes categories, keeping the others", async () => {
    const { graph, provider } = withCategories();
    const mailboxes = await provider.listMailboxes();
    const team = mailboxes.find((m) => m.name === "Team");
    const bobs = mailboxes.find((m) => m.name === "Bob's");
    if (!team || !bobs) throw new Error("no categories");
    await provider.setLabels([id("a"), id("b")], {
      add: [bobs.id],
      remove: [team.id],
    });
    expect(graph.messages.find((m) => m.id === "a")?.categories).toEqual([
      "Bob's",
    ]);
    expect(graph.messages.find((m) => m.id === "b")?.categories).toEqual([
      "Bob's",
    ]);
    const folder = await failure(
      provider.setLabels([id("a")], { add: [box("projects-id")], remove: [] }),
    );
    expect(isMailError(folder) && folder.reason).toBe("notACategory");
  });

  it("creates, recolours and deletes categories, but can't rename them", async () => {
    const { graph, provider } = withCategories();
    const { OUTLOOK_CATEGORY_COLORS } = await import("./folders");
    const red = OUTLOOK_CATEGORY_COLORS[0];
    const created = await provider.createMailbox({
      name: " Urgent ",
      kind: "label",
      ...(red ? { color: red } : {}),
    });
    expect(created).toMatchObject({ name: "Urgent", kind: "label" });
    expect(graph.categories.at(-1)).toMatchObject({
      displayName: "Urgent",
      color: "preset0",
    });
    const duplicate = await failure(
      provider.createMailbox({ name: "Urgent", kind: "label" }),
    );
    expect(isMailError(duplicate) && duplicate.reason).toBe("categoryExists");

    const blue = OUTLOOK_CATEGORY_COLORS[7];
    await provider.updateMailbox(created.id, blue ? { color: blue } : {});
    expect(graph.categories.at(-1)?.color).toBe("preset7");
    const renamed = await failure(
      provider.updateMailbox(created.id, { name: "Later" }),
    );
    expect(isMailError(renamed) && renamed.reason).toBe("categoryRename");

    await provider.deleteMailbox(created.id);
    expect(graph.categories.map((c) => c.displayName)).toEqual([
      "Team",
      "Bob's",
    ]);
    // Like Outlook: mail keeps the name.
    await provider.deleteMailbox(
      (await provider.listMailboxes()).find((m) => m.name === "Team")?.id ??
        box("x"),
    );
    expect(graph.messages.find((m) => m.id === "a")?.categories).toEqual([
      "Team",
    ]);
  });
});

describe("GraphProvider people, senders and signatures", () => {
  it("suggests people and says when the list isn't available", async () => {
    const { graph, provider } = setup();
    graph.people.push({
      displayName: "Sophie Wagner",
      address: "sophie@example.com",
    });
    expect(await provider.searchContacts("soph")).toEqual([
      { name: "Sophie Wagner", address: "sophie@example.com" },
    ]);
    graph.failures.set("GET me/people", 403);
    const error = await failure(provider.searchContacts("soph"));
    expect(isMailError(error, "unavailable") && error.reason).toBe(
      "peopleUnavailable",
    );
  });

  it("sends from the account's address and keeps signatures in the browser", async () => {
    const { provider, settings } = setup();
    expect(await provider.listSenders()).toEqual([
      {
        address: "max@contoso.com",
        name: "Max Muster",
        isDefault: true,
        signature: "",
      },
    ]);
    await provider.updateSignature("Max@Contoso.com", "<p>Max</p>");
    expect((await provider.listSenders())[0]?.signature).toBe("<p>Max</p>");
    expect(settings.getItem("a0.settings.signatures.test")).toContain(
      "<p>Max</p>",
    );
  });

  it("keeps added addresses and catch-all domains in the browser", async () => {
    const { provider, another } = setup();
    expect(provider.capabilities.editSenders).toBe(true);
    await provider.saveSenders(
      [
        {
          address: "shop@contoso.com",
          bccSelf: true,
          isDefault: true,
        },
      ],
      ["contoso.com"],
    );
    // A provider after a reload sees them.
    const again = another();
    expect(await again.listSenders()).toEqual([
      {
        address: "max@contoso.com",
        name: "Max Muster",
        isDefault: false,
        signature: "",
      },
      {
        address: "shop@contoso.com",
        isDefault: true,
        signature: "",
        bccSelf: true,
      },
    ]);
    expect(await again.catchAllDomains()).toEqual(["contoso.com"]);
  });

  it("allows 20 MB of files for personal accounts, 25 MB otherwise", () => {
    expect(setup().provider.capabilities.maxAttachmentBytes).toBe(
      25 * 1024 * 1024,
    );
    expect(
      setup({ personal: true }).provider.capabilities.maxAttachmentBytes,
    ).toBe(20 * 1024 * 1024);
  });
});

describe("GraphProvider conversations", () => {
  /** Anna's conversation: Inbox, your reply in Sent Items, Inbox again. */
  function conversations(graph: FakeGraph) {
    graph.add({
      id: "a1",
      conversationId: "conv-a",
      receivedDateTime: "2026-10-10T10:00:00Z",
    });
    graph.add(
      {
        id: "a2",
        conversationId: "conv-a",
        subject: "Re: a",
        receivedDateTime: "2026-10-12T10:00:00Z",
      },
      "sentitems",
    );
    graph.add({
      id: "a3",
      conversationId: "conv-a",
      receivedDateTime: "2026-10-14T10:00:00Z",
    });
    graph.add({
      id: "b1",
      conversationId: "conv-b",
      receivedDateTime: "2026-10-13T10:00:00Z",
      flag: { flagStatus: "flagged" },
    });
    graph.add({
      id: "c1",
      conversationId: "conv-c",
      receivedDateTime: "2026-10-11T10:00:00Z",
    });
  }
  const ids = (page: {
    items: readonly { id: string; messages: readonly { id: string }[] }[];
  }) =>
    page.items.map((thread) => [
      thread.id,
      thread.messages.map((m) => m.id).join(","),
    ]);

  it("lists each conversation once, newest first, with its messages from every folder", async () => {
    const { graph, provider } = setup();
    conversations(graph);
    // Inbox by date: a3, b1, c1, a1.
    const first = await provider.listThreads({
      mailboxId: box("inbox-id"),
      limit: 2,
    });
    expect(ids(first)).toEqual([
      ["conv-a", "a1,a2,a3"],
      ["conv-b", "b1"],
    ]);
    // a1 is on the next page, but conv-a was already shown with a3.
    const second = await provider.listThreads({
      mailboxId: box("inbox-id"),
      limit: 2,
      ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
    });
    expect(ids(second)).toEqual([["conv-c", "c1"]]);
    expect(second.nextCursor).toBeUndefined();
    // Conversations are fetched batched, without sorting (Graph refuses that).
    expect(graph.requests("GET", /^me\/messages$/).length).toBeGreaterThan(0);
    expect(
      graph
        .requests("GET", /^me\/messages$/)
        .every((request) => request.batched && !request.query.has("$orderby")),
    ).toBe(true);
  });

  it("lists the conversations of Sent Items and of the Flagged view", async () => {
    const { graph, provider } = setup();
    conversations(graph);
    const sent = await provider.listThreads({
      mailboxId: box("sent-id"),
      limit: 10,
    });
    expect(ids(sent)).toEqual([["conv-a", "a1,a2,a3"]]);
    const flagged = await provider.listThreads({
      mailboxId: FLAGGED_VIEW_ID,
      limit: 10,
    });
    expect(ids(flagged)).toEqual([["conv-b", "b1"]]);
  });

  it("sorts search results and oldest first by conversation, also after a reload", async () => {
    const { graph, provider, another } = setup();
    conversations(graph);
    const oldest = await provider.listThreads({
      mailboxId: box("inbox-id"),
      order: "oldest",
      limit: 1,
    });
    // By each conversation's newest Inbox message: c1 (11th), b1 (13th), a3 (14th).
    expect(ids(oldest)).toEqual([["conv-c", "c1"]]);
    // A fresh provider (a reload) continues where the cursor points.
    const next = await another().listThreads({
      mailboxId: box("inbox-id"),
      order: "oldest",
      limit: 2,
      ...(oldest.nextCursor ? { cursor: oldest.nextCursor } : {}),
    });
    expect(ids(next).map(([thread]) => thread)).toEqual(["conv-b", "conv-a"]);

    const found = await provider.listThreads({
      mailboxId: ALL_VIEW_ID,
      search: "re: a",
      limit: 10,
    });
    expect(ids(found)).toEqual([["conv-a", "a1,a2,a3"]]);
  });

  it("opens a whole conversation with bodies and attachments, oldest first", async () => {
    const { graph, provider } = setup();
    conversations(graph);
    const attached = graph.messages.find((m) => m.id === "a2");
    if (attached)
      attached.attachments = [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: "att-1",
          name: "plan.pdf",
          contentType: "application/pdf",
          size: 3,
        },
      ];
    const thread = await provider.getThread(asThreadId("conv-a"));
    expect(thread.messages.map((m) => m.id)).toEqual(["a1", "a2", "a3"]);
    expect(thread.messages[0]?.body).toEqual({ html: "<p>a1</p>" });
    expect(thread.messages[1]?.attachments.map((a) => a.filename)).toEqual([
      "plan.pdf",
    ]);
    expect(provider.capabilities.threads).toBe(true);
  });
});

describe("GraphProvider invitations", () => {
  it("reads which event an Outlook invitation is about", async () => {
    const { graph, provider } = setup();
    graph.add({ id: "invite", subject: "Planning" });
    graph.add({ id: "plain" });
    server.use(
      // Outlook's invitations are event messages, with their event.
      http.get(`${GRAPH_BASE}me/messages/invite`, () =>
        HttpResponse.json({
          id: "invite",
          "@odata.type": "#microsoft.graph.eventMessageRequest",
          subject: "Planning",
          parentFolderId: "inbox-id",
        }),
      ),
    );
    graph.invitations.set("invite", {
      meetingMessageType: "meetingRequest",
      event: { iCalUId: "planning@contoso.com" },
    });
    expect((await provider.getMessage(id("invite"))).invitation).toEqual({
      uid: "planning@contoso.com",
      method: "request",
    });
    expect((await provider.getMessage(id("plain"))).invitation).toBeUndefined();
  });

  it("reads them for a whole conversation, and leaves out one that fails", async () => {
    const { graph, provider } = setup();
    for (const name of ["plain", "invite", "broken"])
      graph.add({
        id: name,
        conversationId: "talk",
        ...(name === "plain"
          ? {}
          : { "@odata.type": "#microsoft.graph.eventMessageRequest" }),
      });
    graph.invitations.set("invite", {
      meetingMessageType: "meetingRequest",
      event: { iCalUId: "planning@contoso.com" },
    });
    const { messages } = await provider.getThread(asThreadId("talk"));
    expect(
      Object.fromEntries(messages.map((m) => [m.id, m.invitation?.uid])),
    ).toEqual({
      plain: undefined,
      invite: "planning@contoso.com",
      broken: undefined,
    });
  });
});
