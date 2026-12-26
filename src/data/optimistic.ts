import type { InfiniteData } from "@tanstack/react-query";
import type { Cursor, MailboxId, MessageId, ThreadId } from "../core/ids";
import type { MailIntent, MessageChange } from "../core/intents";
import type {
  Mailbox,
  Message,
  MessageSummary,
  Page,
  ThreadSummary,
} from "../core/model";
import type {
  MailChange,
  MessageOrder,
  ProviderCapabilities,
} from "../core/provider";

/** Cached shape of a message list (an infinite query). */
export type MessageListData = InfiniteData<
  Page<MessageSummary>,
  Cursor | undefined
>;

/** Cached shape of a conversation list. */
export type ThreadListData = InfiniteData<
  Page<ThreadSummary>,
  Cursor | undefined
>;

export type { MessageChange };

/**
 * Predicts the effect of an intent on the given messages. Messages that
 * wouldn't change (archiving something that isn't in the inbox, marking a
 * read message read) are left out, so an empty result means "nothing to do".
 *
 * Archive follows the mailbox model: label-based providers lose the inbox
 * membership; folder-based providers also gain the archive-role folder.
 */
export function planChanges(
  intent: MailIntent,
  current: readonly MessageSummary[],
  mailboxes: readonly Mailbox[],
  capabilities: ProviderCapabilities,
): MessageChange[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  const inbox = roleId(mailboxes, "inbox");
  const archiveFolder = capabilities.mailboxKinds.includes("folder")
    ? roleId(mailboxes, "archive")
    : undefined;

  const kindOf = new Map(
    mailboxes.map((mailbox) => [mailbox.id, mailbox.kind]),
  );
  const context: ApplyContext = {
    inbox,
    archiveFolder,
    trash: roleId(mailboxes, "trash"),
    junk: roleId(mailboxes, "junk"),
    snoozed: roleId(mailboxes, "snoozed"),
    folders: capabilities.mailboxKinds.includes("folder"),
    kindOf,
    fixed: new Set(
      mailboxes.flatMap(({ id, kind, role }) =>
        kind === "label" && (role === "sent" || role === "drafts") ? [id] : [],
      ),
    ),
  };

  const changes: MessageChange[] = [];
  for (const id of new Set(intent.ids)) {
    const before = byId.get(id);
    if (!before) continue;
    const after = apply(intent, before, context);
    if (after === "deleted")
      changes.push({ id, before, after: before, deleted: true });
    else if (after) changes.push({ id, before, after });
  }
  return changes;
}

interface ApplyContext {
  readonly inbox: MailboxId | undefined;
  readonly archiveFolder: MailboxId | undefined;
  readonly trash: MailboxId | undefined;
  readonly junk: MailboxId | undefined;
  /** The snoozed mailbox, once there is one. */
  readonly snoozed: MailboxId | undefined;
  /** Folder-based provider: special mailboxes are reached by moving. */
  readonly folders: boolean;
  readonly kindOf: ReadonlyMap<MailboxId, Mailbox["kind"]>;
  /** Labels only the provider takes off (Gmail's Sent and Drafts). */
  readonly fixed: ReadonlySet<MailboxId>;
}

/** Mailboxes whose messages appear in no other list (Gmail: Spam and Trash). */
export function isolatingMailboxes(
  mailboxes: readonly Mailbox[],
): ReadonlySet<MailboxId> {
  return new Set(
    mailboxes
      .filter((mailbox) => mailbox.role === "junk" || mailbox.role === "trash")
      .map((mailbox) => mailbox.id),
  );
}

/** The summary with new memberships, or undefined if they don't change. */
function withMailboxes(
  message: MessageSummary,
  mailboxIds: readonly MailboxId[],
): MessageSummary | undefined {
  const next = [...new Set(mailboxIds)];
  const same =
    next.length === message.mailboxIds.length &&
    next.every((id) => message.mailboxIds.includes(id));
  return same ? undefined : { ...message, mailboxIds: next };
}

/** Into a special mailbox: folder providers move there, label providers add it. */
function enter(
  message: MessageSummary,
  target: MailboxId | undefined,
  { folders, kindOf }: ApplyContext,
  alsoLeave: MailboxId | undefined,
): MessageSummary | undefined {
  if (target === undefined || message.mailboxIds.includes(target))
    return undefined;
  const kept = folders
    ? message.mailboxIds.filter((id) => kindOf.get(id) !== "folder")
    : message.mailboxIds.filter((id) => id !== alsoLeave);
  return withMailboxes(message, [...kept, target]);
}

/** Out of a special mailbox: label providers drop it, folder providers move to `fallback`. */
function leave(
  message: MessageSummary,
  source: MailboxId | undefined,
  { folders }: ApplyContext,
  fallback: MailboxId | undefined,
  addBack: MailboxId | undefined,
): MessageSummary | undefined {
  if (source === undefined || !message.mailboxIds.includes(source))
    return undefined;
  const remaining = message.mailboxIds.filter((id) => id !== source);
  if (folders)
    return withMailboxes(
      message,
      fallback === undefined ? remaining : [...remaining, fallback],
    );
  return withMailboxes(
    message,
    addBack === undefined ? remaining : [...remaining, addBack],
  );
}

function apply(
  intent: MailIntent,
  message: MessageSummary,
  context: ApplyContext,
): MessageSummary | "deleted" | undefined {
  const { inbox, archiveFolder, kindOf } = context;
  switch (intent.kind) {
    case "archive": {
      if (inbox === undefined || !message.mailboxIds.includes(inbox)) {
        return undefined;
      }
      const remaining = message.mailboxIds.filter((id) => id !== inbox);
      return {
        ...message,
        mailboxIds:
          archiveFolder === undefined
            ? remaining
            : [...remaining, archiveFolder],
      };
    }
    case "unarchive": {
      if (inbox === undefined || message.mailboxIds.includes(inbox)) {
        return undefined;
      }
      return {
        ...message,
        mailboxIds: [
          inbox,
          ...message.mailboxIds.filter((id) => id !== archiveFolder),
        ],
      };
    }
    case "set-flags": {
      const flags = { ...message.flags, ...intent.flags };
      if (
        flags.seen === message.flags.seen &&
        flags.flagged === message.flags.flagged
      ) {
        return undefined;
      }
      return { ...message, flags };
    }
    case "move": {
      const isFolder = (id: MailboxId) => kindOf.get(id) === "folder";
      // Folders are exclusive: leave every folder. Labels: leave `from`, unless it's a view.
      // Sent and Drafts, as labels, can't be left either.
      const stays =
        kindOf.get(intent.from) === "view" || context.fixed.has(intent.from);
      const kept = isFolder(intent.to)
        ? message.mailboxIds.filter((id) => !isFolder(id))
        : message.mailboxIds.filter((id) => id !== intent.from || stays);
      return withMailboxes(message, [...kept, intent.to]);
    }
    case "set-labels":
      return withMailboxes(message, [
        ...message.mailboxIds.filter((id) => !intent.remove.includes(id)),
        ...intent.add,
      ]);
    case "trash":
      // Gmail keeps the other labels; the message just disappears from them.
      return enter(message, context.trash, context, undefined);
    case "untrash":
      return leave(message, context.trash, context, inbox, undefined);
    case "report-spam":
      return enter(message, context.junk, context, inbox);
    case "not-spam":
      return leave(message, context.junk, context, inbox, inbox);
    case "delete-forever":
      return "deleted";
    case "snooze": {
      const { backFromSnooze: _back, ...rest } = message;
      const isFolder = (id: MailboxId) => kindOf.get(id) === "folder";
      // Out of the Inbox (labels) or out of its folder (folders), into Snoozed.
      const kept = context.folders
        ? message.mailboxIds.filter((id) => !isFolder(id))
        : message.mailboxIds.filter((id) => id !== inbox);
      return {
        ...rest,
        mailboxIds: [
          ...new Set([
            ...kept,
            ...(context.snoozed === undefined ? [] : [context.snoozed]),
          ]),
        ],
        snoozedUntil: intent.until,
      };
    }
    case "unsnooze": {
      if (message.snoozedUntil === undefined) return undefined;
      const { snoozedUntil: _until, ...rest } = message;
      const to = intent.to ?? (context.folders ? inbox : undefined);
      return {
        ...rest,
        mailboxIds: [
          ...new Set([
            ...message.mailboxIds.filter((id) => id !== context.snoozed),
            ...(to === undefined ? [] : [to]),
          ]),
        ],
        ...(intent.back
          ? {
              flags: { ...message.flags, seen: false },
              backFromSnooze: true as const,
            }
          : {}),
      };
    }
    case "clear-back": {
      if (!message.backFromSnooze) return undefined;
      const { backFromSnooze: _back, ...rest } = message;
      return rest;
    }
    case "set-focus":
      // Only the Inbox is split.
      if (
        inbox === undefined ||
        !message.mailboxIds.includes(inbox) ||
        (message.focus ?? "focused") === intent.focus
      )
        return undefined;
      return { ...message, focus: intent.focus };
  }
}

/**
 * Whether a message shows up in the list of `mailbox`. Messages in an
 * isolating mailbox (Spam, Trash; see {@link isolatingMailboxes}) show up
 * only there.
 */
export function belongsTo(
  mailbox: Mailbox,
  message: MessageSummary,
  isolating: ReadonlySet<MailboxId> = new Set(),
): boolean {
  if (
    !isolating.has(mailbox.id) &&
    message.mailboxIds.some((id) => isolating.has(id))
  ) {
    return false;
  }
  if (mailbox.role === "flagged") return message.flags.flagged;
  // Only scheduled mail (a view of drafts or of the server's queue).
  if (mailbox.role === "scheduled") return message.sendAt !== undefined;
  // The Inbox's mail that came back from snooze.
  if (mailbox.standard === "backFromSnooze")
    return message.backFromSnooze === true;
  // A side of the split Inbox (the view's parent).
  if (mailbox.standard === "focused" || mailbox.standard === "other")
    return (
      mailbox.parentId !== undefined &&
      message.mailboxIds.includes(mailbox.parentId) &&
      (message.focus ?? "focused") === mailbox.standard
    );
  if (mailbox.kind === "view") return true;
  return message.mailboxIds.includes(mailbox.id);
}

/** Whether the message is in the list after the change (never, once deleted). */
function staysIn(
  mailbox: Mailbox,
  change: MessageChange,
  isolating: ReadonlySet<MailboxId>,
): boolean {
  return change.deleted !== true && belongsTo(mailbox, change.after, isolating);
}

/** Whether the message was in the list before the change. */
function wasIn(
  mailbox: Mailbox,
  change: MessageChange,
  isolating: ReadonlySet<MailboxId>,
): boolean {
  return (
    change.restored !== true && belongsTo(mailbox, change.before, isolating)
  );
}

/**
 * The changes that take an action back that failed: they undo what it did
 * to each message and keep what changed since (`now`, the messages as they
 * are cached). A message that was moved on meanwhile stays where it is.
 */
export function takeBack(
  changes: readonly MessageChange[],
  now: readonly MessageSummary[],
): MessageChange[] {
  const cached = new Map(now.map((message) => [message.id, message]));
  return changes.map((change): MessageChange => {
    const { id, before, after } = change;
    if (change.deleted === true)
      return { id, before, after: before, restored: true };
    const current = cached.get(id) ?? after;
    const added = after.mailboxIds.filter(
      (mailbox) => !before.mailboxIds.includes(mailbox),
    );
    const movedOn = !added.every((mailbox) =>
      current.mailboxIds.includes(mailbox),
    );
    const mailboxIds = movedOn
      ? current.mailboxIds
      : [
          ...new Set([
            ...before.mailboxIds.filter(
              (mailbox) =>
                current.mailboxIds.includes(mailbox) ||
                !after.mailboxIds.includes(mailbox),
            ),
            ...current.mailboxIds.filter((mailbox) => !added.includes(mailbox)),
          ]),
        ];
    /** The old value where the action's is still there. */
    const old = <T>(was: T, set: T, is: T): T => (is === set ? was : is);
    const {
      snoozedUntil: until,
      backFromSnooze: back,
      focus,
      ...rest
    } = current;
    const oldUntil = old(before.snoozedUntil, after.snoozedUntil, until);
    const oldBack = old(before.backFromSnooze, after.backFromSnooze, back);
    const oldFocus = old(before.focus, after.focus, focus);
    return {
      id,
      before: current,
      after: {
        ...rest,
        mailboxIds,
        flags: {
          seen: old(before.flags.seen, after.flags.seen, current.flags.seen),
          flagged: old(
            before.flags.flagged,
            after.flags.flagged,
            current.flags.flagged,
          ),
        },
        ...(oldUntil === undefined ? {} : { snoozedUntil: oldUntil }),
        ...(oldBack ? { backFromSnooze: true as const } : {}),
        ...(oldFocus === undefined ? {} : { focus: oldFocus }),
      },
    };
  });
}

/**
 * Applies changes to a cached message list: updates rows, removes rows that
 * no longer belong to the mailbox, and re-inserts rows that came back (undo)
 * or got another time (snoozed again) at their place in `order`, as far as
 * the loaded pages reach.
 */
export function patchList(
  data: MessageListData,
  mailbox: Mailbox,
  changes: readonly MessageChange[],
  isolating: ReadonlySet<MailboxId> = new Set(),
  order: MessageOrder = "newest",
): MessageListData {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const sorting = sortingOf(mailbox, order);
  const present = new Set<MessageId>();
  const moved: MessageSummary[] = [];
  let pages: Page<MessageSummary>[] = data.pages.map((page) => ({
    ...page,
    items: page.items.flatMap((item) => {
      const change = byId.get(item.id);
      if (!change) return [item];
      if (!staysIn(mailbox, change, isolating)) return [];
      present.add(item.id);
      const row = patched(item, change.after);
      if (sorting.dateOf(row) === sorting.dateOf(item)) return [row];
      moved.push(row);
      return [];
    }),
  }));

  const returning = changes
    .filter(
      (change) =>
        !present.has(change.id) &&
        staysIn(mailbox, change, isolating) &&
        !wasIn(mailbox, change, isolating),
    )
    .map((change) => change.after);
  for (const row of [...moved, ...returning])
    pages = insertSorted(pages, row, sorting);

  return { ...data, pages };
}

/** A cached row with what a change sets: memberships, flags, snooze and focus. */
function patched(item: MessageSummary, after: MessageSummary): MessageSummary {
  const {
    snoozedUntil: _until,
    backFromSnooze: _back,
    focus: _focus,
    ...rest
  } = item;
  return {
    ...rest,
    mailboxIds: after.mailboxIds,
    flags: after.flags,
    ...(after.snoozedUntil === undefined
      ? {}
      : { snoozedUntil: after.snoozedUntil }),
    ...(after.backFromSnooze ? { backFromSnooze: true as const } : {}),
    ...(after.focus === undefined ? {} : { focus: after.focus }),
  };
}

/** What a list is sorted by, and which way. */
interface Sorting<T> {
  readonly dateOf: (item: T) => string;
  /** The latest first; else the earliest. */
  readonly latestFirst: boolean;
}

/** Scheduled and snoozed mail comes soonest first, whatever the list's order. */
function sortingOf(
  mailbox: Mailbox,
  order: MessageOrder,
): Sorting<MessageSummary> {
  if (mailbox.role === "scheduled")
    return { dateOf: (m) => m.sendAt ?? m.receivedAt, latestFirst: false };
  if (mailbox.role === "snoozed")
    return {
      dateOf: (m) => m.snoozedUntil ?? m.receivedAt,
      latestFirst: false,
    };
  return { dateOf: (m) => m.receivedAt, latestFirst: order === "newest" };
}

/** Puts a row at its place; `pages` itself if that isn't loaded yet. */
function insertSorted<T>(
  pages: Page<T>[],
  row: T,
  { dateOf, latestFirst }: Sorting<T>,
): Page<T>[] {
  const date = dateOf(row);
  const comesAfter = (item: T) =>
    latestFirst ? dateOf(item) < date : dateOf(item) > date;
  for (const [pageIndex, page] of pages.entries()) {
    const index = page.items.findIndex(comesAfter);
    if (index !== -1) {
      const items = [...page.items];
      items.splice(index, 0, row);
      return pages.map((p, i) => (i === pageIndex ? { ...p, items } : p));
    }
  }
  // Past everything loaded: append only if there's nothing more to load.
  const last = pages.at(-1);
  if (!last || last.nextCursor !== undefined) return pages;
  return pages.map((p, i) =>
    i === pages.length - 1 ? { ...p, items: [...p.items, row] } : p,
  );
}

/**
 * Applies changes reported by the provider (see `MailProvider.changesSince`)
 * to a cached list: rows update in place, leave when they no longer belong,
 * and new ones come in at their date position (within the loaded pages).
 */
export function applyServerChanges(
  data: MessageListData,
  mailbox: Mailbox,
  changes: readonly MailChange[],
  isolating: ReadonlySet<MailboxId> = new Set(),
  order: MessageOrder = "newest",
): MessageListData {
  const latest = new Map<MessageId, MessageSummary | null>();
  for (const change of changes)
    latest.set(
      change.kind === "removed" ? change.id : change.message.id,
      change.kind === "removed" ? null : change.message,
    );
  if (latest.size === 0) return data;

  const sorting = sortingOf(mailbox, order);
  const present = new Set<MessageId>();
  let pages: Page<MessageSummary>[] = data.pages.map((page) => ({
    ...page,
    items: page.items.flatMap((item) => {
      if (!latest.has(item.id)) return [item];
      const next = latest.get(item.id);
      // One that got another time comes in again below.
      if (next && sorting.dateOf(next) !== sorting.dateOf(item)) return [];
      present.add(item.id);
      return next && belongsTo(mailbox, next, isolating) ? [next] : [];
    }),
  }));
  for (const [id, message] of latest)
    if (message && !present.has(id) && belongsTo(mailbox, message, isolating))
      pages = insertSorted(pages, message, sorting);
  return { ...data, pages };
}

/** Applies a change to a cached full message. */
export function patchMessage(message: Message, change: MessageChange): Message {
  const {
    snoozedUntil: _until,
    backFromSnooze: _back,
    focus: _focus,
    ...rest
  } = message;
  return { ...rest, ...patched(message, change.after) };
}

/** Adjusts total and unread counts of the mailbox list. */
export function patchCounts(
  mailboxes: readonly Mailbox[],
  changes: readonly MessageChange[],
): Mailbox[] {
  const isolating = isolatingMailboxes(mailboxes);
  return mailboxes.map((mailbox) => {
    if (!mailbox.counts || changes.length === 0) return mailbox;
    let { total, unread } = mailbox.counts;
    for (const change of changes) {
      const { before, after } = change;
      const was = wasIn(mailbox, change, isolating);
      const is = staysIn(mailbox, change, isolating);
      total += Number(is) - Number(was);
      unread +=
        Number(is && !after.flags.seen) - Number(was && !before.flags.seen);
    }
    const counts = { total: Math.max(0, total), unread: Math.max(0, unread) };
    return counts.total === mailbox.counts.total &&
      counts.unread === mailbox.counts.unread
      ? mailbox
      : { ...mailbox, counts };
  });
}

function roleId(
  mailboxes: readonly Mailbox[],
  role: Mailbox["role"],
): MailboxId | undefined {
  return mailboxes.find((mailbox) => mailbox.role === role)?.id;
}

/** The conversation of a message (one of its own if the provider has none). */
export function threadIdOf(message: MessageSummary): ThreadId {
  return message.threadId ?? (message.id as string as ThreadId);
}

/**
 * The messages of a conversation that show in `mailbox`: those in Spam or
 * Trash only there, the others everywhere else (your replies from Sent show
 * in the Inbox's conversation too).
 */
export function visibleMessages<T extends MessageSummary>(
  thread: { readonly messages: readonly T[] },
  mailbox: Mailbox,
  isolating: ReadonlySet<MailboxId>,
): T[] {
  return thread.messages.filter((message) =>
    isolating.has(mailbox.id)
      ? message.mailboxIds.includes(mailbox.id)
      : !message.mailboxIds.some((id) => isolating.has(id)),
  );
}

/**
 * Whether a conversation shows up in `mailbox`: one of its messages does.
 * In a split Inbox it's only on one side, that of its newest Inbox message.
 */
export function threadBelongsTo(
  mailbox: Mailbox,
  thread: ThreadSummary,
  isolating: ReadonlySet<MailboxId> = new Set(),
): boolean {
  if (mailbox.standard === "focused" || mailbox.standard === "other") {
    const inbox = mailbox.parentId;
    const newest = thread.messages.findLast(
      (message) =>
        inbox !== undefined &&
        message.mailboxIds.includes(inbox) &&
        !message.mailboxIds.some((id) => isolating.has(id)),
    );
    return newest !== undefined && belongsTo(mailbox, newest, isolating);
  }
  return thread.messages.some((message) =>
    belongsTo(mailbox, message, isolating),
  );
}

/** Date of a conversation's newest message shown in `mailbox`. */
function threadDate(
  mailbox: Mailbox,
  isolating: ReadonlySet<MailboxId>,
): (thread: ThreadSummary) => string {
  return (thread) => {
    const shown = visibleMessages(thread, mailbox, isolating);
    return (shown.length > 0 ? shown : thread.messages).reduce(
      (latest, message) =>
        message.receivedAt > latest ? message.receivedAt : latest,
      "",
    );
  };
}

const byDate = (a: MessageSummary, b: MessageSummary) =>
  a.receivedAt.localeCompare(b.receivedAt);

/**
 * A conversation with changes applied to its messages (deleted ones
 * dropped, those of a deletion taken back put in again); the same object if
 * none of them is its.
 */
function changedThread(
  thread: ThreadSummary,
  byId: ReadonlyMap<MessageId, MessageChange>,
): ThreadSummary {
  const ids = new Set(thread.messages.map((message) => message.id));
  const restored = [...byId.values()].filter(
    (change) =>
      change.restored === true &&
      !ids.has(change.id) &&
      threadIdOf(change.after) === thread.id,
  );
  if (restored.length === 0 && !thread.messages.some((m) => byId.has(m.id)))
    return thread;
  const messages = thread.messages.flatMap((message) => {
    const change = byId.get(message.id);
    if (!change) return [message];
    if (change.deleted === true) return [];
    return [patched(message, change.after)];
  });
  return {
    ...thread,
    messages:
      restored.length === 0
        ? messages
        : [...messages, ...restored.map((change) => change.after)].sort(byDate),
  };
}

/**
 * {@link patchList} for conversation lists: messages change inside their
 * rows, rows leave when none of their messages belongs any more, and
 * conversations that come back (undo) are rebuilt: from `known` (as they
 * were last seen) with the changes applied, else from the changed messages.
 */
export function patchThreadList(
  data: ThreadListData,
  mailbox: Mailbox,
  changes: readonly MessageChange[],
  isolating: ReadonlySet<MailboxId> = new Set(),
  order: MessageOrder = "newest",
  known: ReadonlyMap<ThreadId, ThreadSummary> = new Map(),
): ThreadListData {
  const byId = new Map(changes.map((change) => [change.id, change]));
  let pages: Page<ThreadSummary>[] = data.pages.map((page) => ({
    ...page,
    items: page.items.flatMap((thread) => {
      const next = changedThread(thread, byId);
      if (next === thread) return [thread];
      return next.messages.length > 0 &&
        threadBelongsTo(mailbox, next, isolating)
        ? [next]
        : [];
    }),
  }));

  const present = new Set(
    data.pages.flatMap((page) => page.items.map((thread) => thread.id)),
  );
  const returning = new Map<ThreadId, MessageChange[]>();
  for (const change of changes) {
    const id = threadIdOf(change.after);
    if (present.has(id) || change.deleted === true) continue;
    returning.set(id, [...(returning.get(id) ?? []), change]);
  }
  for (const [id, group] of returning) {
    const base = known.get(id)?.messages ?? [];
    const changed = new Set(group.map((change) => change.id));
    const rest = base.filter((message) => !changed.has(message.id));
    const before = {
      id,
      messages: [
        ...rest,
        ...group.flatMap((c) => (c.restored === true ? [] : [c.before])),
      ].sort(byDate),
    };
    const after = {
      id,
      messages: [...rest, ...group.map((c) => c.after)].sort(byDate),
    };
    if (
      threadBelongsTo(mailbox, after, isolating) &&
      !threadBelongsTo(mailbox, before, isolating)
    )
      pages = insertSorted(pages, after, {
        dateOf: threadDate(mailbox, isolating),
        latestFirst: order === "newest",
      });
  }
  return { ...data, pages };
}

/**
 * {@link applyServerChanges} for conversation lists: a message updates in
 * its row or joins its conversation's row (which then moves to its new date
 * position); a message of a conversation that isn't listed starts a row,
 * with the conversation's other messages from `whole` (see
 * {@link startingThreads}).
 */
export function applyServerChangesToThreads(
  data: ThreadListData,
  mailbox: Mailbox,
  changes: readonly MailChange[],
  isolating: ReadonlySet<MailboxId> = new Set(),
  order: MessageOrder = "newest",
  whole: ReadonlyMap<ThreadId, ThreadSummary> = new Map(),
): ThreadListData {
  const latest = new Map<MessageId, MessageSummary | null>();
  for (const change of changes)
    latest.set(
      change.kind === "removed" ? change.id : change.message.id,
      change.kind === "removed" ? null : change.message,
    );
  if (latest.size === 0) return data;
  const dateOf = threadDate(mailbox, isolating);
  const sorting = { dateOf, latestFirst: order === "newest" };
  const joining = byConversation(latest.values());

  const moved: ThreadSummary[] = [];
  const listed = new Set<ThreadId>();
  let pages: Page<ThreadSummary>[] = data.pages.map((page) => ({
    ...page,
    items: page.items.flatMap((thread) => {
      listed.add(thread.id);
      const known = new Set(thread.messages.map((message) => message.id));
      const added = (joining.get(thread.id) ?? []).filter(
        (message) => !known.has(message.id),
      );
      const touched =
        added.length > 0 ||
        thread.messages.some((message) => latest.has(message.id));
      if (!touched) return [thread];
      const messages = [
        ...thread.messages.flatMap((message) => {
          if (!latest.has(message.id)) return [message];
          const next = latest.get(message.id);
          return next ? [next] : [];
        }),
        ...added,
      ].sort(byDate);
      const next = { ...thread, messages };
      if (messages.length === 0 || !threadBelongsTo(mailbox, next, isolating))
        return [];
      // A newer message moves the conversation; otherwise it stays put.
      if (dateOf(next) !== dateOf(thread)) {
        moved.push(next);
        return [];
      }
      return [next];
    }),
  }));
  for (const thread of moved) pages = insertSorted(pages, thread, sorting);
  for (const [id, messages] of joining) {
    if (listed.has(id)) continue;
    const rest = (whole.get(id)?.messages ?? []).filter(
      (message) => !latest.has(message.id),
    );
    const thread = { id, messages: [...rest, ...messages].sort(byDate) };
    if (threadBelongsTo(mailbox, thread, isolating))
      pages = insertSorted(pages, thread, sorting);
  }
  return { ...data, pages };
}

/** Messages by the conversation they're in. */
function byConversation(
  messages: Iterable<MessageSummary | null>,
): Map<ThreadId, MessageSummary[]> {
  const groups = new Map<ThreadId, MessageSummary[]>();
  for (const message of messages) {
    if (!message) continue;
    const id = threadIdOf(message);
    groups.set(id, [...(groups.get(id) ?? []), message]);
  }
  return groups;
}

/**
 * The conversations {@link applyServerChangesToThreads} would start a row
 * for: the list doesn't know their other messages, so they have to be
 * loaded first, or the row (and every action on it) would stand for the
 * changed messages only.
 */
export function startingThreads(
  data: ThreadListData,
  mailbox: Mailbox,
  changes: readonly MailChange[],
  isolating: ReadonlySet<MailboxId> = new Set(),
  order: MessageOrder = "newest",
): ThreadId[] {
  const listed = new Set(
    data.pages.flatMap((page) => page.items.map((thread) => thread.id)),
  );
  const pages = [...data.pages];
  const sorting = {
    dateOf: threadDate(mailbox, isolating),
    latestFirst: order === "newest",
  };
  const messages = changes.flatMap((change) =>
    change.kind === "removed" ? [] : [change.message],
  );
  return [...byConversation(messages)].flatMap(([id, group]) => {
    const row = { id, messages: [...group].sort(byDate) };
    return !listed.has(id) &&
      threadBelongsTo(mailbox, row, isolating) &&
      insertSorted(pages, row, sorting) !== pages
      ? [id]
      : [];
  });
}
