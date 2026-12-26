// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  asAccountId,
  asCursor,
  asMailboxId,
  asMessageId,
  asThreadId,
  messageKey,
} from "../core/ids";
import type { Mailbox, MessageSummary, ThreadSummary } from "../core/model";
import { rowsLeaving, threadRows } from "./listRows";
import {
  applyServerChangesToThreads,
  isolatingMailboxes,
  patchThreadList,
  startingThreads,
  threadBelongsTo,
  type MessageChange,
  type ThreadListData,
} from "./optimistic";

const ACCOUNT = asAccountId("gmail:me@example.com");

const box = (id: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id: asMailboxId(id),
  name: id,
  kind: "label",
  selectable: true,
  hidden: false,
  assignable: true,
  ...extra,
});
const inbox = box("inbox", { role: "inbox" });
const sent = box("sent", { role: "sent" });
const trash = box("trash", { role: "trash" });
const isolating = isolatingMailboxes([inbox, sent, trash]);

function message(
  id: string,
  thread: string,
  minutesAgo: number,
  mailboxIds: string[],
): MessageSummary {
  return {
    id: asMessageId(id),
    threadId: asThreadId(thread),
    mailboxIds: mailboxIds.map(asMailboxId),
    to: [],
    subject: id,
    snippet: id,
    receivedAt: new Date(
      Date.parse("2026-10-18T12:00:00Z") - minutesAgo * 60_000,
    ).toISOString(),
    flags: { seen: true, flagged: false },
    hasAttachments: false,
  };
}

// t1: Anna asks (Inbox), I answer (Sent); t2: one Inbox message.
const a1 = message("a1", "t1", 30, ["inbox"]);
const a2 = message("a2", "t1", 20, ["sent"]);
const b1 = message("b1", "t2", 10, ["inbox"]);
const t1: ThreadSummary = { id: asThreadId("t1"), messages: [a1, a2] };
const t2: ThreadSummary = { id: asThreadId("t2"), messages: [b1] };

const list = (...threads: ThreadSummary[]): ThreadListData => ({
  pages: [{ items: threads }],
  pageParams: [undefined],
});
const order = (data: ThreadListData) =>
  data.pages.flatMap((page) => page.items.map((thread) => thread.id));
const change = (
  before: MessageSummary,
  after: Partial<MessageSummary>,
): MessageChange => ({ id: before.id, before, after: { ...before, ...after } });

describe("conversation rows", () => {
  it("show where any message is, keyed by the oldest message", () => {
    expect(threadBelongsTo(inbox, t1, isolating)).toBe(true);
    expect(threadBelongsTo(sent, t1, isolating)).toBe(true);
    const [row] = threadRows(ACCOUNT, [t1], inbox, isolating);
    // The newest message shown in the Inbox's conversation is my reply.
    expect(row).toMatchObject({ id: "a1", summary: { id: "a2" } });
  });

  it("leave a list when no message is in it any more, and come back on undo", () => {
    const archived = change(a1, { mailboxIds: [] });
    const patched = patchThreadList(list(t2, t1), inbox, [archived], isolating);
    expect(order(patched)).toEqual(["t2"]);
    const rows = threadRows(ACCOUNT, [t2, t1], inbox, isolating);
    expect([
      ...rowsLeaving(rows, ACCOUNT, inbox, [archived], isolating),
    ]).toEqual([messageKey(ACCOUNT, asMessageId("a1"))]);

    const undone = patchThreadList(
      patched,
      inbox,
      [{ id: a1.id, before: archived.after, after: a1 }],
      isolating,
      "newest",
      new Map([[t1.id, t1]]),
    );
    expect(order(undone)).toEqual(["t2", "t1"]);
    // Rebuilt from what was known, my reply included.
    expect(undone.pages[0]?.items[1]?.messages.map((m) => m.id)).toEqual([
      "a1",
      "a2",
    ]);
  });

  it("move up when a new message joins, and start rows for new conversations", () => {
    const reply = message("a3", "t1", 1, ["inbox"]);
    const fresh = message("c1", "t3", 5, ["inbox"]);
    const next = applyServerChangesToThreads(list(t2, t1), inbox, [
      { kind: "added", message: reply },
      { kind: "added", message: fresh },
    ]);
    expect(order(next)).toEqual(["t1", "t3", "t2"]);
    expect(next.pages[0]?.items[0]?.messages.map((m) => m.id)).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
  });

  it("start with the whole conversation, not only its new message", () => {
    // t1 isn't loaded in the list; someone answers after three weeks.
    const reply = message("a3", "t1", 1, ["inbox"]);
    const changes = [{ kind: "added", message: reply }] as const;
    const data = list(t2);
    expect(startingThreads(data, inbox, changes, isolating)).toEqual(["t1"]);
    const next = applyServerChangesToThreads(
      data,
      inbox,
      changes,
      isolating,
      "newest",
      new Map([[t1.id, t1]]),
    );
    expect(order(next)).toEqual(["t1", "t2"]);
    expect(next.pages[0]?.items[0]?.messages.map((m) => m.id)).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
    // Nothing to load for rows that are there, elsewhere or not loaded yet.
    const none = (threads: ThreadListData, changed: MessageSummary) =>
      startingThreads(
        threads,
        inbox,
        [{ kind: "added", message: changed }],
        isolating,
      );
    expect(none(list(t2, t1), reply)).toEqual([]);
    expect(none(data, message("x", "t9", 1, ["sent"]))).toEqual([]);
    const more: ThreadListData = {
      pages: [{ items: [t2], nextCursor: asCursor("more") }],
      pageParams: [undefined],
    };
    expect(none(more, message("x", "t9", 60, ["inbox"]))).toEqual([]);
  });

  it("sit on the side of the split Inbox where their newest Inbox message is", () => {
    const side = (standard: "focused" | "other") =>
      box(standard, { kind: "view", standard, parentId: inbox.id });
    const [focused, other] = [side("focused"), side("other")];
    const old = {
      ...message("o1", "t1", 30, ["inbox"]),
      focus: "other",
    } as const;
    const mine = message("o2", "t1", 20, ["sent"]);
    const thread = { id: asThreadId("t1"), messages: [old, mine] };
    expect(threadBelongsTo(other, thread, isolating)).toBe(true);
    expect(threadBelongsTo(focused, thread, isolating)).toBe(false);

    const reply = {
      ...message("o3", "t1", 1, ["inbox"]),
      focus: "focused",
    } as const;
    const changes = [{ kind: "added", message: reply }] as const;
    const whole = new Map([[thread.id, thread]]);
    const apply = (data: ThreadListData, mailbox: Mailbox) =>
      order(
        applyServerChangesToThreads(
          data,
          mailbox,
          changes,
          isolating,
          "newest",
          whole,
        ),
      );
    expect(apply(list(thread), other)).toEqual([]);
    expect(apply(list(), focused)).toEqual(["t1"]);
  });

  it("drop deleted messages, and the row with the last one", () => {
    const next = applyServerChangesToThreads(list(t2, t1), inbox, [
      { kind: "removed", id: b1.id },
    ]);
    expect(order(next)).toEqual(["t1"]);
  });

  it("keep trashed messages out of other lists' rows", () => {
    const trashed = message("a3", "t1", 1, ["trash"]);
    const thread = { ...t1, messages: [a1, a2, trashed] };
    const [row] = threadRows(ACCOUNT, [thread], inbox, isolating);
    expect(row?.summary.id).toBe("a2");
    const [inTrash] = threadRows(ACCOUNT, [thread], trash, isolating);
    expect(inTrash?.summary.id).toBe("a3");
  });
});
