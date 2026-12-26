// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  asCursor,
  asMailboxId,
  asMessageId,
  type MessageId,
} from "../core/ids";
import type { Mailbox, MessageSummary } from "../core/model";
import type { ProviderCapabilities } from "../core/provider";
import {
  isolatingMailboxes,
  applyServerChanges,
  belongsTo,
  patchCounts,
  patchList,
  planChanges,
  takeBack,
  type MessageListData,
} from "./optimistic";

const box = (id: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id: asMailboxId(id),
  name: id,
  kind: "label",
  selectable: true,
  hidden: false,
  assignable: true,
  ...extra,
});

const inbox = box("inbox", { role: "inbox", counts: { unread: 2, total: 3 } });
const work = box("work", { counts: { unread: 1, total: 2 } });
const spam = box("spam", { role: "junk" });
const all = box("all", { kind: "view", role: "all" });
const starred = box("starred", {
  kind: "view",
  role: "flagged",
  counts: { unread: 0, total: 1 },
});
const archiveFolder = box("archive", {
  kind: "folder",
  role: "archive",
  counts: { unread: 0, total: 0 },
});
const mailboxes = [inbox, work, spam, all, starred, archiveFolder];

const labels: ProviderCapabilities = {
  mailboxKinds: ["label", "view"],
  archive: true,
  settableFlags: ["seen", "flagged"],
  move: true,
  labels: true,
  trash: true,
  spam: true,
  deleteForever: true,
  compose: true,
  contacts: false,
  maxAttachmentBytes: 25 * 1024 * 1024,
  manageMailboxes: true,
  mailboxEditing: {
    label: { rename: true, colors: [], nest: true, hide: true },
  },
  threads: true,
  senders: true,
  rawSource: true,
  editSenders: false,
  calendarMail: false,
  signatureStore: "provider",
};
const folders: ProviderCapabilities = { ...labels, mailboxKinds: ["folder"] };

function message(
  id: string,
  minutesAgo: number,
  mailboxIds: string[],
  seen = true,
  flagged = false,
): MessageSummary {
  return {
    id: asMessageId(id),
    mailboxIds: mailboxIds.map(asMailboxId),
    to: [],
    subject: id,
    snippet: "",
    receivedAt: new Date(
      Date.parse("2026-10-18T12:00:00Z") - minutesAgo * 60_000,
    ).toISOString(),
    flags: { seen, flagged },
    hasAttachments: false,
  };
}

const m1 = message("m1", 1, ["inbox", "work"], false);
const m2 = message("m2", 2, ["inbox"], true, true);
const m3 = message("m3", 3, ["inbox"], false);
const m4 = message("m4", 4, ["spam"], false);
const ids = (...names: string[]) => names.map(asMessageId);

function list(items: MessageSummary[], nextCursor?: string): MessageListData {
  return {
    pages: [
      { items, ...(nextCursor ? { nextCursor: asCursor(nextCursor) } : {}) },
    ],
    pageParams: [undefined],
  };
}
const rowIds = (data: MessageListData): MessageId[] =>
  data.pages.flatMap((p) => p.items.map((i) => i.id));

describe("planChanges", () => {
  it("archive drops the inbox membership and skips messages outside the inbox", () => {
    const changes = planChanges(
      { kind: "archive", ids: ids("m1", "m4", "missing") },
      [m1, m4],
      mailboxes,
      labels,
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.after.mailboxIds).toEqual(["work"]);
  });

  it("archive moves to the archive folder for folder-based providers", () => {
    const [change] = planChanges(
      { kind: "archive", ids: ids("m3") },
      [m3],
      mailboxes,
      folders,
    );
    expect(change?.after.mailboxIds).toEqual(["archive"]);
    const [back] = planChanges(
      { kind: "unarchive", ids: ids("m3") },
      [change!.after],
      mailboxes,
      folders,
    );
    expect(back?.after.mailboxIds).toEqual(["inbox"]);
  });

  it("set-flags only reports messages whose flags change", () => {
    const changes = planChanges(
      { kind: "set-flags", ids: ids("m1", "m2"), flags: { seen: true } },
      [m1, m2],
      mailboxes,
      labels,
    );
    expect(changes.map((c) => c.id)).toEqual(["m1"]);
    expect(changes[0]?.after.flags).toEqual({ seen: true, flagged: false });
  });
});

describe("belongsTo", () => {
  it("uses membership for labels and the flag for the starred view", () => {
    expect(belongsTo(inbox, m1)).toBe(true);
    expect(belongsTo(spam, m1)).toBe(false);
    expect(belongsTo(all, m4)).toBe(true);
    expect(belongsTo(starred, m2)).toBe(true);
    expect(belongsTo(starred, m1)).toBe(false);
  });
});

describe("patchList", () => {
  const archiveM1 = planChanges(
    { kind: "archive", ids: ids("m1") },
    [m1],
    mailboxes,
    labels,
  );

  it("removes archived rows from the inbox but keeps them in labels and All Mail", () => {
    expect(rowIds(patchList(list([m1, m2, m3]), inbox, archiveM1))).toEqual([
      "m2",
      "m3",
    ]);
    const inWork = patchList(list([m1]), work, archiveM1);
    expect(rowIds(inWork)).toEqual(["m1"]);
    expect(inWork.pages[0]?.items[0]?.mailboxIds).toEqual(["work"]);
    expect(rowIds(patchList(list([m1, m2]), all, archiveM1))).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("re-inserts restored rows at their date position", () => {
    const archived = patchList(list([m1, m2, m3]), inbox, archiveM1);
    const [restore] = planChanges(
      { kind: "unarchive", ids: ids("m2") },
      [m2],
      mailboxes,
      labels,
    );
    expect(restore).toBeUndefined(); // m2 is still in the inbox: nothing to do
    const back = planChanges(
      { kind: "unarchive", ids: ids("m1") },
      [archiveM1[0]!.after],
      mailboxes,
      labels,
    );
    expect(rowIds(patchList(archived, inbox, back))).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("re-inserts restored rows at their place in an oldest-first list", () => {
    const archiveM2 = planChanges(
      { kind: "archive", ids: ids("m2") },
      [m2],
      mailboxes,
      labels,
    );
    const oldestFirst = list([m3, m2, m1]);
    const archived = patchList(
      oldestFirst,
      inbox,
      archiveM2,
      new Set(),
      "oldest",
    );
    expect(rowIds(archived)).toEqual(["m3", "m1"]);
    const back = planChanges(
      { kind: "unarchive", ids: ids("m2") },
      [archiveM2[0]!.after],
      mailboxes,
      labels,
    );
    expect(
      rowIds(patchList(archived, inbox, back, new Set(), "oldest")),
    ).toEqual(["m3", "m2", "m1"]);
  });

  it("doesn't append restored rows beyond the loaded pages", () => {
    const old = message("old", 999, ["work"]);
    const back = planChanges(
      { kind: "unarchive", ids: ids("old") },
      [old],
      mailboxes,
      labels,
    );
    expect(rowIds(patchList(list([m1], "more"), inbox, back))).toEqual(["m1"]);
    expect(rowIds(patchList(list([m1]), inbox, back))).toEqual(["m1", "old"]);
  });

  it("updates flags in place", () => {
    const read = planChanges(
      { kind: "set-flags", ids: ids("m3"), flags: { seen: true } },
      [m3],
      mailboxes,
      labels,
    );
    expect(
      patchList(list([m3]), inbox, read).pages[0]?.items[0]?.flags.seen,
    ).toBe(true);
  });
});

describe("patchCounts", () => {
  it("adjusts unread and total counts for membership and read changes", () => {
    const changes = [
      ...planChanges(
        { kind: "archive", ids: ids("m1") },
        [m1],
        mailboxes,
        labels,
      ),
      ...planChanges(
        { kind: "set-flags", ids: ids("m3"), flags: { seen: true } },
        [m3],
        mailboxes,
        labels,
      ),
    ];
    const patched = patchCounts(mailboxes, changes);
    expect(patched.find((m) => m.id === inbox.id)?.counts).toEqual({
      unread: 0,
      total: 2,
    });
    // m1 stays in Work and stays unread.
    expect(patched.find((m) => m.id === work.id)).toBe(work);
  });

  it("never goes below zero", () => {
    const unstar = planChanges(
      { kind: "set-flags", ids: ids("m2"), flags: { flagged: false } },
      [m2],
      mailboxes,
      labels,
    );
    const patched = patchCounts(
      [
        box("starred", {
          kind: "view",
          role: "flagged",
          counts: { unread: 0, total: 0 },
        }),
      ],
      unstar,
    );
    expect(patched[0]?.counts).toEqual({ unread: 0, total: 0 });
  });
});

describe("move and set-labels", () => {
  it("moves from a label: leaves the source, joins the target", () => {
    const [change] = planChanges(
      { kind: "move", ids: ids("m3"), from: inbox.id, to: work.id },
      [m3],
      mailboxes,
      labels,
    );
    expect(change?.after.mailboxIds).toEqual(["work"]);
    expect(rowIds(patchList(list([m2, m3]), inbox, [change!]))).toEqual(["m2"]);
    // Inserted into a cached Work list at its date position.
    expect(rowIds(patchList(list([m1]), work, [change!]))).toEqual([
      "m1",
      "m3",
    ]);
    const counts = patchCounts(mailboxes, [change!]);
    expect(counts.find((m) => m.id === inbox.id)?.counts).toEqual({
      unread: 1,
      total: 2,
    });
    expect(counts.find((m) => m.id === work.id)?.counts).toEqual({
      unread: 2,
      total: 3,
    });
  });

  it("moving out of a view only adds the target", () => {
    const [change] = planChanges(
      { kind: "move", ids: ids("m2"), from: starred.id, to: work.id },
      [m2],
      mailboxes,
      labels,
    );
    expect(change?.after.mailboxIds).toEqual(["inbox", "work"]);
    expect(change?.after.flags.flagged).toBe(true);
  });

  it("moving into a folder leaves every other folder", () => {
    const inFolder = message("f", 5, ["archive"]);
    const projects = box("projects", { kind: "folder" });
    const [change] = planChanges(
      { kind: "move", ids: ids("f"), from: archiveFolder.id, to: projects.id },
      [inFolder],
      [...mailboxes, projects],
      folders,
    );
    expect(change?.after.mailboxIds).toEqual(["projects"]);
  });

  it("set-labels adds and removes, and skips messages that wouldn't change", () => {
    const changes = planChanges(
      { kind: "set-labels", ids: ids("m1", "m2"), add: [work.id], remove: [] },
      [m1, m2],
      mailboxes,
      labels,
    );
    expect(changes.map((c) => [c.id, c.after.mailboxIds])).toEqual([
      ["m2", ["inbox", "work"]],
    ]);
    const [removed] = planChanges(
      { kind: "set-labels", ids: ids("m1"), add: [], remove: [work.id] },
      [m1],
      mailboxes,
      labels,
    );
    expect(removed?.after.mailboxIds).toEqual(["inbox"]);
  });
});

describe("trash, spam and deletion", () => {
  const trash = box("trash", {
    role: "trash",
    counts: { unread: 0, total: 0 },
  });
  const boxes = [inbox, work, spam, all, trash];
  const isolating = new Set([spam.id, trash.id]);
  const plan = (
    intent: Parameters<typeof planChanges>[0],
    messages: MessageSummary[],
  ) => planChanges(intent, messages, boxes, labels);

  it("trash hides the message from every list but Trash", () => {
    const changes = plan({ kind: "trash", ids: ids("m1") }, [m1]);
    expect(changes[0]?.after.mailboxIds).toEqual(["inbox", "work", "trash"]);
    expect(
      rowIds(patchList(list([m1, m2]), inbox, changes, isolating)),
    ).toEqual(["m2"]);
    expect(rowIds(patchList(list([m1]), work, changes, isolating))).toEqual([]);
    expect(rowIds(patchList(list([m1, m2]), all, changes, isolating))).toEqual([
      "m2",
    ]);
    expect(rowIds(patchList(list([]), trash, changes, isolating))).toEqual([
      "m1",
    ]);
    const counts = patchCounts(boxes, changes);
    expect(counts.find((m) => m.id === work.id)?.counts).toEqual({
      unread: 0,
      total: 1,
    });
    expect(counts.find((m) => m.id === trash.id)?.counts).toEqual({
      unread: 1,
      total: 1,
    });
  });

  it("untrash brings it back", () => {
    const [trashed] = plan({ kind: "trash", ids: ids("m1") }, [m1]);
    const back = plan({ kind: "untrash", ids: ids("m1") }, [trashed!.after]);
    expect(back[0]?.after.mailboxIds).toEqual(["inbox", "work"]);
    expect(rowIds(patchList(list([m2]), inbox, back, isolating))).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("reports spam out of the inbox and back with not-spam", () => {
    const [reported] = plan({ kind: "report-spam", ids: ids("m2") }, [m2]);
    expect(reported?.after.mailboxIds).toEqual(["spam"]);
    const [restored] = plan({ kind: "not-spam", ids: ids("m2") }, [
      reported!.after,
    ]);
    expect(restored?.after.mailboxIds).toEqual(["inbox"]);
  });

  it("delete-forever removes the row everywhere and from every count", () => {
    const [trashed] = plan({ kind: "trash", ids: ids("m3") }, [m3]);
    const deleted = plan({ kind: "delete-forever", ids: ids("m3") }, [
      trashed!.after,
    ]);
    expect(deleted[0]?.deleted).toBe(true);
    expect(
      rowIds(patchList(list([trashed!.after]), trash, deleted, isolating)),
    ).toEqual([]);
    expect(rowIds(patchList(list([m3]), all, deleted, isolating))).toEqual([]);
    const counted = patchCounts(
      [{ ...trash, counts: { unread: 1, total: 1 } }],
      deleted,
    );
    expect(counted[0]?.counts).toEqual({ unread: 0, total: 0 });
  });
});

describe("snooze", () => {
  const snoozed = box("snoozed", {
    role: "snoozed",
    assignable: false,
    counts: { unread: 0, total: 0 },
  });
  const back = box("back", {
    kind: "view",
    standard: "backFromSnooze",
    hidden: true,
  });
  const boxes = [inbox, work, all, snoozed, back];
  const until = "2026-11-03T07:00:00.000Z";

  it("takes mail out of the Inbox into Snoozed with its time, and back unread and marked", () => {
    const [snooze] = planChanges(
      { kind: "snooze", ids: ids("m1"), until },
      [m1],
      boxes,
      labels,
    );
    expect(snooze?.after).toMatchObject({
      mailboxIds: ["work", "snoozed"],
      snoozedUntil: until,
    });
    expect(rowIds(patchList(list([m1, m2]), inbox, [snooze!]))).toEqual(["m2"]);
    expect(rowIds(patchList(list([]), snoozed, [snooze!]))).toEqual(["m1"]);

    const [wake] = planChanges(
      { kind: "unsnooze", ids: ids("m1"), to: inbox.id, back: true },
      [snooze!.after],
      boxes,
      labels,
    );
    expect(wake?.after).toMatchObject({
      mailboxIds: ["work", "inbox"],
      flags: { seen: false },
      backFromSnooze: true,
    });
    expect(wake?.after.snoozedUntil).toBeUndefined();
    expect(belongsTo(back, wake!.after)).toBe(true);
    expect(rowIds(patchList(list([]), back, [wake!]))).toEqual(["m1"]);

    const [opened] = planChanges(
      { kind: "clear-back", ids: ids("m1") },
      [wake!.after],
      boxes,
      labels,
    );
    expect(belongsTo(back, opened!.after)).toBe(false);
    // Only mail that's marked changes.
    expect(
      planChanges({ kind: "clear-back", ids: ids("m2") }, [m2], boxes, labels),
    ).toEqual([]);
  });

  it("leaves a folder account's folder, and comes back into the Inbox by default", () => {
    const folderBoxes = [
      box("inbox", { kind: "folder", role: "inbox" }),
      box("snoozed", { kind: "folder", role: "snoozed" }),
      archiveFolder,
    ];
    const archived = message("a1", 1, ["archive"]);
    const [snooze] = planChanges(
      { kind: "snooze", ids: ids("a1"), until },
      [archived],
      folderBoxes,
      folders,
    );
    expect(snooze?.after.mailboxIds).toEqual(["snoozed"]);
    const [wake] = planChanges(
      { kind: "unsnooze", ids: ids("a1"), to: null, back: false },
      [snooze!.after],
      folderBoxes,
      folders,
    );
    expect(wake?.after.mailboxIds).toEqual(["inbox"]);
    expect(wake?.after.backFromSnooze).toBeUndefined();
  });
});

describe("Focused and Other", () => {
  const folderInbox = box("inbox", {
    kind: "folder",
    role: "inbox",
    counts: { unread: 2, total: 3 },
  });
  const view = (standard: "focused" | "other", unread: number) =>
    box(standard, {
      kind: "view",
      standard,
      parentId: folderInbox.id,
      hidden: true,
      counts: { unread, total: unread },
    });
  const boxes = [
    folderInbox,
    view("focused", 2),
    view("other", 0),
    archiveFolder,
  ];
  const unreadIn = (mailboxes: readonly Mailbox[], id: string) =>
    mailboxes.find((mailbox) => mailbox.id === asMailboxId(id))?.counts?.unread;

  it("moves Inbox mail between the sides, with the lists and counts following", () => {
    const [change] = planChanges(
      { kind: "set-focus", ids: ids("m1", "m4"), focus: "other" },
      [m1, message("m4", 4, ["archive"], false)],
      boxes,
      folders,
    );
    // Only Inbox mail has a side.
    expect(change?.id).toBe("m1");
    expect(change?.after.focus).toBe("other");
    const [focusedView, otherView] = [boxes[1], boxes[2]];
    expect(belongsTo(focusedView!, m1)).toBe(true);
    expect(belongsTo(otherView!, change!.after)).toBe(true);
    expect(rowIds(patchList(list([m1, m2]), focusedView!, [change!]))).toEqual([
      "m2",
    ]);
    expect(rowIds(patchList(list([]), otherView!, [change!]))).toEqual(["m1"]);
    const counts = patchCounts(boxes, [change!]);
    expect(unreadIn(counts, "focused")).toBe(1);
    expect(unreadIn(counts, "other")).toBe(1);
    expect(unreadIn(counts, "inbox")).toBe(2);
    // Already there: nothing to do.
    expect(
      planChanges(
        { kind: "set-focus", ids: ids("m1"), focus: "other" },
        [change!.after],
        boxes,
        folders,
      ),
    ).toEqual([]);
  });
});

describe("lists sorted by their own time", () => {
  const at = (hour: number) =>
    `2026-10-19T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const scheduled = box("scheduled", { kind: "view", role: "scheduled" });
  const snoozed = box("snoozed", { role: "snoozed" });
  const later = (name: string, received: number, time: number) => ({
    ...message(name, received, ["snoozed", "drafts"]),
    sendAt: at(time),
    snoozedUntil: at(time),
  });
  // The one that's due last came in first, and the other way round.
  const rows = [later("s8", 1, 8), later("s12", 9, 12)];

  it("have new rows at the place of their time, soonest first", () => {
    const ten = later("s10", 20, 10);
    for (const mailbox of [scheduled, snoozed])
      for (const order of ["newest", "oldest"] as const) {
        expect(
          rowIds(
            applyServerChanges(
              list(rows),
              mailbox,
              [{ kind: "added", message: ten }],
              undefined,
              order,
            ),
          ),
        ).toEqual(["s8", "s10", "s12"]);
        const before = message("s10", 20, ["inbox"]);
        expect(
          rowIds(
            patchList(
              list(rows),
              mailbox,
              [{ id: ten.id, before, after: ten }],
              undefined,
              order,
            ),
          ),
        ).toEqual(["s8", "s10", "s12"]);
      }
  });

  it("move a row whose time changed", () => {
    const [s8] = rows;
    const moved = { ...s8!, sendAt: at(20), snoozedUntil: at(20) };
    expect(
      rowIds(
        patchList(list(rows), snoozed, [
          { id: moved.id, before: s8!, after: moved },
        ]),
      ),
    ).toEqual(["s12", "s8"]);
    expect(
      rowIds(
        applyServerChanges(list(rows), scheduled, [
          { kind: "updated", message: moved },
        ]),
      ),
    ).toEqual(["s12", "s8"]);
  });
});

describe("Sent and Drafts as labels", () => {
  it("stay on a message that's moved, but as folders they're left", () => {
    const sentLabel = box("sent", { role: "sent" });
    const mine = message("mine", 1, ["sent"]);
    const move = {
      kind: "move",
      ids: ids("mine"),
      from: sentLabel.id,
      to: work.id,
    } as const;
    const [labelled] = planChanges(move, [mine], [sentLabel, work], labels);
    expect(labelled?.after.mailboxIds).toEqual(["sent", "work"]);
    const [filed] = planChanges(
      move,
      [mine],
      [
        { ...sentLabel, kind: "folder" },
        { ...work, kind: "folder" },
      ],
      folders,
    );
    expect(filed?.after.mailboxIds).toEqual(["work"]);
  });
});

describe("takeBack", () => {
  const archived = {
    id: m1.id,
    before: m1,
    after: { ...m1, mailboxIds: [asMailboxId("work")] },
  };

  it("undoes a change and keeps what else changed since", () => {
    const now = {
      ...archived.after,
      mailboxIds: [asMailboxId("work"), asMailboxId("receipts")],
      flags: { seen: true, flagged: true },
    };
    const [back] = takeBack([archived], [now]);
    expect(back?.after.mailboxIds).toEqual(["inbox", "work", "receipts"]);
    expect(back?.after.flags).toEqual({ seen: true, flagged: true });
  });

  it("leaves a message where it was moved on to", () => {
    const trashed = {
      id: m2.id,
      before: { ...m2, mailboxIds: [asMailboxId("inbox")] },
      after: { ...m2, mailboxIds: [asMailboxId("archive")] },
    };
    const now = { ...m2, mailboxIds: [asMailboxId("projects")] };
    expect(takeBack([trashed], [now])[0]?.after.mailboxIds).toEqual([
      "projects",
    ]);
  });

  it("brings a message back that couldn't be deleted", () => {
    const deleted = {
      id: m2.id,
      before: m2,
      after: m2,
      deleted: true,
    } as const;
    const gone = patchList(list([m1, m2, m3]), inbox, [deleted]);
    expect(rowIds(gone)).toEqual(["m1", "m3"]);
    const back = takeBack([deleted], []);
    expect(rowIds(patchList(gone, inbox, back))).toEqual(["m1", "m2", "m3"]);
    const counts = patchCounts(patchCounts(mailboxes, [deleted]), back);
    expect(counts.find((m) => m.id === inbox.id)?.counts).toEqual(inbox.counts);
  });
});

describe("applyServerChanges", () => {
  const isolating = isolatingMailboxes(mailboxes);
  const fresh = message("m0", 0, ["inbox"], false);

  it("puts new mail at its date position and updates rows in place", () => {
    const read = { ...m3, flags: { seen: true, flagged: false } };
    const next = applyServerChanges(
      list([m1, m2, m3]),
      inbox,
      [
        { kind: "added", message: fresh },
        { kind: "updated", message: read },
      ],
      isolating,
    );
    expect(rowIds(next)).toEqual(["m0", "m1", "m2", "m3"]);
    expect(next.pages[0]?.items[3]?.flags.seen).toBe(true);
  });

  it("drops rows that left the mailbox or are gone, and keeps Spam apart", () => {
    const archived = { ...m1, mailboxIds: [asMailboxId("work")] };
    const spammed = { ...m2, mailboxIds: [asMailboxId("spam")] };
    const next = applyServerChanges(
      list([m1, m2, m3]),
      inbox,
      [
        { kind: "updated", message: archived },
        { kind: "updated", message: spammed },
        { kind: "removed", id: asMessageId("m3") },
      ],
      isolating,
    );
    expect(rowIds(next)).toEqual([]);
    expect(
      rowIds(
        applyServerChanges(
          list([m1]),
          all,
          [{ kind: "updated", message: spammed }],
          isolating,
        ),
      ),
    ).toEqual(["m1"]);
  });

  it("keeps the order of oldest-first lists and stays within loaded pages", () => {
    expect(
      rowIds(
        applyServerChanges(
          list([m3, m2, m1]),
          inbox,
          [{ kind: "added", message: fresh }],
          isolating,
          "oldest",
        ),
      ),
    ).toEqual(["m3", "m2", "m1", "m0"]);
    // Newer mail beyond what's loaded of an oldest-first list waits for paging.
    expect(
      rowIds(
        applyServerChanges(
          list([m3, m2], "more"),
          inbox,
          [{ kind: "added", message: fresh }],
          isolating,
          "oldest",
        ),
      ),
    ).toEqual(["m3", "m2"]);
  });
});
