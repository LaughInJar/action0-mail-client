import {
  draftAttachments,
  type Draft,
  type DraftInput,
  type OutgoingAttachment,
  type SentDraft,
} from "../../core/compose";
import { isMailError, MailError } from "../../core/errors";
import {
  asCursor,
  asDraftId,
  asMailboxId,
  asMessageId,
  asSyncToken,
  asThreadId,
  type AttachmentId,
  type Cursor,
  type DraftId,
  type MailboxId,
  type MessageId,
  type SyncToken,
  type ThreadId,
} from "../../core/ids";
import type {
  EmailAddress,
  Focus,
  FocusRule,
  Invitation,
  Mailbox,
  MailboxColor,
  MailboxCounts,
  Message,
  MessageFlags,
  MessageSummary,
  Page,
  Sender,
  Thread,
  ThreadSummary,
} from "../../core/model";
import type {
  ChangeSet,
  ListMessagesQuery,
  MailboxChange,
  MailChange,
  MailProvider,
  MessageOrder,
  MutationResult,
  NewMailbox,
  ProviderCapabilities,
  SenderSettings,
  CalendarMail,
} from "../../core/provider";
import {
  formatSendAtMarker,
  parseSendAtMarker,
  type Schedule,
} from "../../core/schedule";
import { encodeBase64 } from "../../lib/base64url";
import { foldText } from "../../lib/text";
import { waitFor } from "../../lib/shared";
import { buildMessage } from "../mime/buildMessage";
import { sendOneClickUnsubscribe } from "../oneClickUnsubscribe";
import { SenderStore, type OwnAddress } from "../senderStore";
import {
  CATEGORIES_GROUP,
  categoryName,
  FLAGGED_VIEW_ID,
  focusOfView,
  focusViewsOf,
  SCHEDULED_VIEW_ID,
  BACK_VIEW_ID,
  SNOOZED_FOLDER,
  FOLDER_SELECT,
  folderIdsOf,
  internalIds,
  isViewId,
  mapFolders,
  OUTLOOK_CATEGORY_COLORS,
  presetOf,
  ROOT_FOLDER,
  toCategory,
  toMailbox,
  WELL_KNOWN_NAMES,
  type WellKnownFolders,
} from "./folders";
import {
  GRAPH_BASE,
  graphErrorCode,
  type BatchRequest,
  type BatchResult,
  type GraphHttp,
  type QueryParams,
} from "./http";
import {
  ATTACHMENT_SELECT,
  headerOf,
  MESSAGE_SELECT,
  messageIds,
  SNOOZE_EXPAND,
  SNOOZE_PROPERTY,
  SUMMARY_SELECT,
  toAddresses,
  toAttachmentInfo,
  toInvitation,
  toMessage,
  toMessageSummary,
  toRecipient,
} from "./mappers";
import type {
  GraphAttachment,
  GraphCategory,
  GraphFocusOverride,
  GraphMailFolder,
  GraphMessage,
  GraphPage,
  GraphPerson,
  GraphUploadSession,
  GraphUser,
} from "./types";

/** Files up to this size go up in one request; bigger ones use an upload session. */
export const SMALL_ATTACHMENT_BYTES = 3 * 1024 * 1024;

/** Upload session chunks: a multiple of 320 KiB, as Graph requires. */
export const UPLOAD_CHUNK_BYTES = 12 * 320 * 1024;

/** Live updates follow mail received in this many days (older mail: read state and moves only). */
export const DELTA_WINDOW_DAYS = 30;

/** More changes than this at once: callers reload instead. */
const MAX_CHANGES = 100;

/** Oldest-first search results kept for paging. */
const MAX_SNAPSHOTS = 5;

/** At most this many search results are sorted oldest first. */
const MAX_SORTED_RESULTS = 1000;

/** Pages fetched at most to fill one page of a view (filtered client-side). */
const MAX_VIEW_PAGES = 5;

/** Scheduled mails listed at most. */
const MAX_SCHEDULED = 1000;

/** Messages of one conversation fetched at most. */
const MAX_THREAD_MESSAGES = 100;

/** Messages read at most to list conversations oldest first. */
const MAX_OLDEST_SCAN = 20_000;

/** Most messages Graph returns per page (`$top`). */
export const MAX_PAGE_SIZE = 1000;

/** `$select` for ordering conversations: just enough to group and filter. */
const ORDER_SELECT =
  "id,conversationId,receivedDateTime,parentFolderId,flag,categories,inferenceClassification";

/** Paging by date (see {@link DateCursor}) starts a cursor with this. */
const DATE_CURSOR = "date:";

/** Mail can show up in a change list this long after it was created. */
const LATE_MS = 10 * 60 * 1000;

/** The newest messages a change token remembers at most. */
const MAX_RECENT = 200;

/** Without a store (tests): nothing is kept. */
const NO_SENDERS = new SenderStore(undefined, "");

/** Options of {@link GraphProvider}. */
export interface GraphProviderOptions {
  /** A personal account (Outlook.com): 20 MB of attachments instead of 25. */
  readonly personal?: boolean;
  /** From addresses and signatures (Graph can't list aliases or signatures). */
  readonly senders?: SenderStore;
  /** For requests to senders (one-click unsubscribe). */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/**
 * Where a list by date goes on: at a second, leaving out the messages of
 * that second already shown. Graph's own next links count messages
 * (`$skip`), so whatever leaves the list meanwhile (archived, say) would
 * make the next page start too late and skip as many.
 */
interface DateCursor {
  /** Received at (ISO, whole seconds as Graph gives them). */
  readonly at: string;
  readonly seen: readonly string[];
}

/** What {@link GraphProvider.changesSince} keeps in its (opaque) token. */
interface DeltaState {
  /**
   * When the newest message seen so far was created, by Outlook's clock
   * (epoch ms; 0: none yet). This computer's clock may be off.
   */
  readonly since: number;
  /** The messages created shortly before that and known already, with when. */
  readonly recent: Readonly<Record<string, number>>;
  /** Delta link per tracked folder. */
  readonly folders: Readonly<Record<string, string>>;
  /** Delta link of the folder tree. */
  readonly tree: string;
}

const enc = encodeURIComponent;

/** A `$search` value: quoted, as Graph requires. */
function searchValue(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The first failure of a batch, thrown; the bodies otherwise. */
function bodiesOrThrow<T>(results: readonly BatchResult<T>[]): T[] {
  return results.map((result) => {
    if (!result.ok) throw result.error;
    return result.body;
  });
}

/** A leaf name for a folder: trimmed and not empty. */
function checkedName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "")
    throw new MailError("provider", "A folder needs a name.", {
      reason: "folderNeedsName",
    });
  return trimmed;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * MAPI's deferred send time (PidTagDeferredSendTime): Exchange holds a mail
 * sent with it in the Outbox until then.
 */
const DEFERRED_SEND = "SystemTime 0x3FEF";

/**
 * Where a personal account's scheduled draft keeps its time: a property of
 * action0's own, which never becomes a header.
 */
const SEND_AT_PROPERTY =
  "String {8a3b7c2e-5d41-4f0a-9b6e-a0c1d2e3f405} Name action0SendAt";

/** The value of an expanded extended property, if set. */
function propertyOf(message: GraphMessage, id: string): string | undefined {
  return (
    message.singleValueExtendedProperties?.find(
      (property) => property.id.toLowerCase() === id.toLowerCase(),
    )?.value || undefined
  );
}

/** The fields of a draft that a create or update sets. */
function draftFields(draft: DraftInput, marked: boolean) {
  return {
    // Drafts of personal accounts keep their Send later time (empty: none).
    ...(marked
      ? {
          singleValueExtendedProperties: [
            {
              id: SEND_AT_PROPERTY,
              value: draft.schedule ? formatSendAtMarker(draft.schedule) : "",
            },
          ],
        }
      : {}),
    ...(draft.from ? { from: toRecipient(draft.from) } : {}),
    replyTo: (draft.replyTo ?? []).map(toRecipient),
    subject: draft.subject,
    body: { contentType: "html", content: draft.html },
    toRecipients: draft.to.map(toRecipient),
    ccRecipients: draft.cc.map(toRecipient),
    bccRecipients: draft.bcc.map(toRecipient),
  };
}

/**
 * {@link MailProvider} for Exchange Online and Outlook.com, through
 * Microsoft Graph. Folders are exclusive (`folder` mailboxes); Flagged and
 * All mail are views. Message ids are immutable, so they survive moves.
 */
export class GraphProvider implements MailProvider {
  readonly capabilities: ProviderCapabilities;
  readonly #http: GraphHttp;
  readonly #options: GraphProviderOptions;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #wellKnown: Promise<WellKnownFolders> | undefined;
  /** The Snoozed folder's id, once known. */
  #snoozedId: string | undefined;
  #me: Promise<OwnAddress> | undefined;
  /** Files of drafts already uploaded: draft id → (local id → attachment id). */
  readonly #uploaded = new Map<string, Map<string, string>>();
  /** Sorted results kept for paging (messages, or conversation ids), by key. */
  readonly #snapshots = new Map<string, readonly unknown[]>();
  #nextSnapshot = 1;

  constructor(http: GraphHttp, options: GraphProviderOptions = {}) {
    this.#http = http;
    this.#options = options;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    this.capabilities = {
      // Folders, and Outlook's categories as labels.
      mailboxKinds: ["folder", "label", "view"],
      archive: true,
      settableFlags: ["seen", "flagged"],
      move: true,
      labels: true,
      trash: true,
      spam: true,
      deleteForever: true,
      compose: true,
      contacts: true,
      maxAttachmentBytes: (options.personal ? 20 : 25) * 1024 * 1024,
      manageMailboxes: true,
      mailboxEditing: {
        folder: { rename: true, colors: [], nest: true, hide: false },
        // Graph can only change a category's colour.
        label: {
          rename: false,
          colors: OUTLOOK_CATEGORY_COLORS,
          nest: false,
          hide: false,
        },
      },
      threads: true,
      senders: true,
      editSenders: true,
      rawSource: true,
      calendarMail: true,
      signatureStore: "browser",
      // Exchange holds scheduled mail for work and school accounts; whether
      // it does for Outlook.com isn't known, so those wait in Drafts.
      scheduling: options.personal ? "drafts" : "held",
      // Graph can't snooze: action0's folder and property do.
      snooze: true,
      focusedInbox: true,
    };
  }

  async listMailboxes(signal?: AbortSignal): Promise<readonly Mailbox[]> {
    const wellKnown = await this.#wellKnownFolders();
    const internal = internalIds(wellKnown);
    const all: GraphMailFolder[] = [];
    let level = await this.#all<GraphMailFolder>(
      "me/mailFolders",
      { $select: FOLDER_SELECT, $top: 250 },
      signal,
    );
    while (level.length > 0) {
      all.push(...level);
      const parents = level.filter(
        (folder) =>
          (folder.childFolderCount ?? 0) > 0 && !internal.has(folder.id),
      );
      const pages = bodiesOrThrow(
        await this.#http.batch<GraphPage<GraphMailFolder>>(
          parents.map((folder) => ({
            method: "GET",
            path: `me/mailFolders/${enc(folder.id)}/childFolders?$select=${FOLDER_SELECT}&$top=250`,
          })),
          signal,
        ),
      );
      level = pages.flatMap((page) => page.value ?? []);
    }
    const categories = await this.#categories(signal);
    const folders = mapFolders(all, wellKnown);
    // Snooze's folder, for listing it by return time.
    const snoozed = folders.find((mailbox) => mailbox.role === "snoozed");
    if (snoozed) this.#snoozedId = snoozed.id;
    const inbox = folders.find((mailbox) => mailbox.role === "inbox");
    return [
      ...folders,
      ...(inbox ? focusViewsOf(inbox, await this.#otherCounts(signal)) : []),
      ...(categories.length > 0 ? [CATEGORIES_GROUP, ...categories] : []),
    ];
  }

  /** What Outlook put into Other: all of it and the unread (undefined if Graph won't count). */
  async #otherCounts(
    signal: AbortSignal | undefined,
  ): Promise<MailboxCounts | undefined> {
    const count = (filter: string): BatchRequest => ({
      method: "GET",
      path: `me/mailFolders/inbox/messages?${new URLSearchParams({
        $filter: filter,
        $count: "true",
        $top: "1",
        $select: "id",
      }).toString()}`,
      headers: { ConsistencyLevel: "eventual" },
    });
    const [total, unread] = await this.#http.batch<{
      "@odata.count"?: number;
    }>(
      [
        count("inferenceClassification eq 'other'"),
        count("isRead eq false and inferenceClassification eq 'other'"),
      ],
      signal,
    );
    const totalCount = total?.ok ? total.body["@odata.count"] : undefined;
    const unreadCount = unread?.ok ? unread.body["@odata.count"] : undefined;
    return totalCount === undefined || unreadCount === undefined
      ? undefined
      : { total: totalCount, unread: unreadCount };
  }

  /**
   * The user's categories as labels, by name, with their unread mail where
   * Graph counts it. None while the permission for them is missing (an
   * account that hasn't reconnected since).
   */
  async #categories(signal: AbortSignal | undefined): Promise<Mailbox[]> {
    let categories: readonly GraphCategory[];
    try {
      categories =
        (
          await this.#http.get<GraphPage<GraphCategory>>(
            "me/outlook/masterCategories",
            undefined,
            signal,
          )
        ).value ?? [];
    } catch (error) {
      if (error instanceof MailError && error.status === 403) return [];
      throw error;
    }
    const sorted = [...categories].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
    const counts = await this.#http.batch<{ "@odata.count"?: number }>(
      sorted.map((category) => ({
        method: "GET",
        path: `me/messages?${new URLSearchParams({
          $filter: `isRead eq false and ${categoryFilter(category.displayName)}`,
          $count: "true",
          $top: "1",
          $select: "id",
        }).toString()}`,
        headers: { ConsistencyLevel: "eventual" },
      })),
      signal,
    );
    return sorted.map((category, index) => {
      const result = counts[index];
      const unread = result?.ok ? result.body["@odata.count"] : undefined;
      return toCategory(category, unread);
    });
  }

  async listMessages(
    { mailboxId, search, order = "newest", cursor, limit }: ListMessagesQuery,
    signal?: AbortSignal,
  ): Promise<Page<MessageSummary>> {
    if (mailboxId === SCHEDULED_VIEW_ID)
      return this.#snapshotPage(
        cursor,
        limit,
        () => this.#scheduled(search, signal),
        (items) => Promise.resolve(items),
      );
    if (mailboxId === BACK_VIEW_ID) return this.#backFromSnooze(limit, signal);
    if (mailboxId === this.#snoozedId)
      return this.#snapshotPage(
        cursor,
        limit,
        () => this.#snoozedMessages(mailboxId, search, signal),
        (items) => Promise.resolve(items),
      );
    const text = search?.trim();
    const keep = await this.#viewFilter(mailboxId);
    if (text && order === "oldest")
      return this.#snapshotPage(
        cursor,
        limit,
        async () =>
          (await this.#matches(mailboxId, text, keep, signal)).sort((a, b) =>
            a.receivedAt.localeCompare(b.receivedAt),
          ),
        (items) => Promise.resolve(items),
      );

    const view = isViewId(mailboxId);
    // Views filter what Graph returns, so a page may need a few requests.
    const items: MessageSummary[] = [];
    let next =
      cursor ??
      (text
        ? asCursor(
            this.#http.url(messagesPath(mailboxId), {
              $search: searchValue(text),
              $select: SUMMARY_SELECT,
              $expand: SNOOZE_EXPAND,
              $top: limit,
            }).href,
          )
        : undefined);
    for (let pages = 0; pages < MAX_VIEW_PAGES; pages++) {
      const page = await this.#listPage(mailboxId, order, limit, next, signal);
      items.push(...page.messages.map(toMessageSummary).filter(keep));
      next = page.next;
      if (!view || items.length > 0 || next === undefined) break;
    }
    return {
      items,
      ...(next === undefined ? {} : { nextCursor: next }),
    };
  }

  /**
   * Outlook's conversations (its conversation id) with a message in the
   * mailbox. Graph can't list conversations, so newest first walks the
   * mailbox's messages page by page and shows each conversation on the page
   * that holds its newest message there (so it appears exactly once). Search
   * and oldest first collect and sort the conversations first, then page
   * through them as a snapshot.
   */
  async listThreads(
    { mailboxId, search, order = "newest", cursor, limit }: ListMessagesQuery,
    signal?: AbortSignal,
  ): Promise<Page<ThreadSummary>> {
    if (mailboxId === SCHEDULED_VIEW_ID)
      // One row per scheduled mail, like Drafts.
      return this.#snapshotPage(
        cursor,
        limit,
        async () =>
          (await this.#scheduled(search, signal)).map(
            (message): ThreadSummary => ({
              id: message.threadId ?? asThreadId(message.id),
              messages: [message],
            }),
          ),
        (items) => Promise.resolve(items),
      );
    const text = search?.trim();
    const keep = await this.#viewFilter(mailboxId);
    if (text || order === "oldest")
      return this.#snapshotPage(
        cursor,
        limit,
        () => this.#conversationOrder(mailboxId, text, order, keep, signal),
        async (ids) => {
          const threads = await this.#threadSummaries(ids, signal);
          return ids.flatMap((id) => {
            const thread = threads.get(id);
            return thread ? [thread] : [];
          });
        },
      );

    const inbox = (await this.#wellKnownFolders()).get("inbox");
    // Focused and Other: a conversation sits where its newest Inbox message is.
    const belongs = (message: MessageSummary) =>
      focusOfView(mailboxId) !== undefined
        ? inbox !== undefined && message.mailboxIds.includes(asMailboxId(inbox))
        : isViewId(mailboxId)
          ? keep(message)
          : message.mailboxIds.includes(mailboxId);
    const items: ThreadSummary[] = [];
    let next = cursor;
    for (let pages = 0; pages < MAX_VIEW_PAGES; pages++) {
      const page = await this.#listPage(
        mailboxId,
        "newest",
        limit,
        next,
        signal,
      );
      next = page.next;
      const listed = page.messages.map(toMessageSummary).filter(keep);
      const onPage = new Set<string>(listed.map((message) => message.id));
      const ids = [...new Set(listed.map(conversationOf))];
      const threads = await this.#threadSummaries(ids, signal, listed);
      for (const id of ids) {
        const thread = threads.get(id);
        const newest = thread?.messages.filter(belongs).at(-1);
        // Shown on an earlier page if its newest message there is newer.
        if (thread && newest && onPage.has(newest.id)) items.push(thread);
      }
      if (items.length > 0 || next === undefined) break;
    }
    return {
      items,
      ...(next === undefined ? {} : { nextCursor: next }),
    };
  }

  /** A whole conversation from every folder, with bodies and attachments, oldest first. */
  async getThread(id: ThreadId, signal?: AbortSignal): Promise<Thread> {
    let messages = await this.#all<GraphMessage>(
      "me/messages",
      {
        $filter: conversationFilter(id),
        $select: MESSAGE_SELECT,
        $expand: SNOOZE_EXPAND,
        $top: 50,
      },
      signal,
      MAX_THREAD_MESSAGES,
    );
    if (messages.length === 0) {
      // A message without a conversation id is a conversation of its own.
      const { message } = await this.#fetchMessage(asMessageId(id), signal);
      messages = [message];
    }
    const [attachmentPages, invitations] = await Promise.all([
      this.#http.batch<GraphPage<GraphAttachment>>(
        messages.map((message) => ({
          method: "GET",
          path: `me/messages/${enc(message.id)}/attachments?$select=${ATTACHMENT_SELECT}`,
        })),
        signal,
      ),
      this.#invitationsOf(messages, signal),
    ]);
    const attachments = bodiesOrThrow(attachmentPages);
    return {
      id,
      messages: messages
        .map((message, index) =>
          toMessage(
            message,
            attachments[index]?.value ?? [],
            invitations.get(message.id),
          ),
        )
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)),
    };
  }

  async getMessage(id: MessageId, signal?: AbortSignal): Promise<Message> {
    const { message, attachments } = await this.#fetchMessage(id, signal);
    const invitations = await this.#invitationsOf([message], signal);
    return toMessage(message, attachments, invitations.get(message.id));
  }

  /**
   * The invitations that event messages (Outlook's invitations,
   * cancellations and answers) among `messages` are about, by message id:
   * their events' UIDs. A failed lookup just leaves one out.
   */
  async #invitationsOf(
    messages: readonly GraphMessage[],
    signal: AbortSignal | undefined,
  ): Promise<ReadonlyMap<string, Invitation>> {
    const events = messages.filter((message) =>
      message["@odata.type"]?.includes("eventMessage"),
    );
    const found = new Map<string, Invitation>();
    if (events.length === 0) return found;
    try {
      const results = await this.#http.batch<GraphMessage>(
        events.map((message) => ({
          method: "GET",
          path: `me/messages/${enc(message.id)}/microsoft.graph.eventMessage?${new URLSearchParams(
            {
              $select: "id,meetingMessageType",
              $expand: "event($select=iCalUId)",
            },
          ).toString()}`,
        })),
        signal,
      );
      for (const [index, { id }] of events.entries()) {
        const result = results[index];
        const invitation = result?.ok ? toInvitation(result.body) : undefined;
        if (invitation) found.set(id, invitation);
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    return found;
  }

  getAttachment(
    messageId: MessageId,
    attachmentId: AttachmentId,
    signal?: AbortSignal,
  ): Promise<Blob> {
    return this.#http.getBlob(
      `me/messages/${enc(messageId)}/attachments/${enc(attachmentId)}/$value`,
      signal,
    );
  }

  /** `$value`: the message's MIME content, as Exchange keeps it. */
  async getRawMessage(
    id: MessageId,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const blob = await this.#http.getBlob(
      `me/messages/${enc(id)}/$value`,
      signal,
    );
    return new Uint8Array(await blob.arrayBuffer());
  }

  archive(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "archive", signal);
  }

  unarchive(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "inbox", signal);
  }

  async setFlags(
    ids: readonly MessageId[],
    flags: Partial<MessageFlags>,
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    const body = {
      ...(flags.seen === undefined ? {} : { isRead: flags.seen }),
      ...(flags.flagged === undefined
        ? {}
        : { flag: { flagStatus: flags.flagged ? "flagged" : "notFlagged" } }),
    };
    bodiesOrThrow(
      await this.#http.batch(
        ids.map((id) => ({
          method: "PATCH",
          path: `me/messages/${enc(id)}`,
          body,
        })),
        signal,
      ),
    );
    return {};
  }

  /**
   * Lists the folder's unread mail, every page (for a view: all mail with the
   * view's filter, keeping only what the view shows), then marks it read,
   * batched. Listing finishes first: changing `isRead` while paging through
   * `isRead eq false` would shift the pages.
   */
  async markAllRead(
    mailboxId: MailboxId,
    signal?: AbortSignal,
  ): Promise<readonly MessageId[]> {
    // The group node isn't a view of its own; listing it would read all mail.
    if (mailboxId === CATEGORIES_GROUP.id) throw notAFolder(mailboxId);
    const keep = await this.#viewFilter(mailboxId);
    const filter = viewFilterOf(mailboxId);
    const unread = await this.#all<GraphMessage>(
      messagesPath(mailboxId),
      {
        $filter:
          filter === undefined
            ? "isRead eq false"
            : `isRead eq false and ${filter}`,
        // What the view's filter looks at.
        $select: "id,parentFolderId,flag,categories,inferenceClassification",
        $top: MAX_PAGE_SIZE,
      },
      signal,
    );
    const ids = unread
      .map(toMessageSummary)
      .filter(keep)
      .map((message) => message.id);
    await this.setFlags(ids, { seen: true }, signal);
    return ids;
  }

  move(
    ids: readonly MessageId[],
    options: { readonly from: MailboxId; readonly to: MailboxId },
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    // Graph moves a message out of whichever folder it's in.
    const { to } = options;
    if (isViewId(to)) return Promise.reject(notAFolder(to));
    return this.#moveAll(ids, to, signal);
  }

  /** Adds and removes categories (the only labels Outlook has). */
  async setLabels(
    ids: readonly MessageId[],
    {
      add,
      remove,
    }: {
      readonly add: readonly MailboxId[];
      readonly remove: readonly MailboxId[];
    },
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    const names = (mailboxIds: readonly MailboxId[]) =>
      mailboxIds.map((id) => {
        const name = categoryName(id);
        if (name === undefined) throw notACategory(id);
        return name;
      });
    const added = names(add);
    const removed = new Set(names(remove));
    // Graph replaces the whole list, so read each message's first.
    const current = bodiesOrThrow(
      await this.#http.batch<Pick<GraphMessage, "categories">>(
        ids.map((id) => ({
          method: "GET",
          path: `me/messages/${enc(id)}?$select=categories`,
        })),
        signal,
      ),
    );
    bodiesOrThrow(
      await this.#http.batch(
        ids.map((id, index) => ({
          method: "PATCH",
          path: `me/messages/${enc(id)}`,
          body: {
            categories: [
              ...new Set([
                ...(current[index]?.categories ?? []).filter(
                  (name) => !removed.has(name),
                ),
                ...added,
              ]),
            ],
          },
        })),
        signal,
      ),
    );
    return {};
  }

  trash(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "deleteditems", signal);
  }

  /** Graph doesn't say where a message was before, so it goes back to the inbox. */
  untrash(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "inbox", signal);
  }

  reportSpam(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "junkemail", signal);
  }

  notSpam(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    return this.#moveAll(ids, "inbox", signal);
  }

  /** Like Outlook's Shift+Delete: "Recover deleted items" can still bring them back for a while. */
  async deleteForever(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    bodiesOrThrow(
      await this.#http.batch(
        ids.map((id) => ({ method: "DELETE", path: `me/messages/${enc(id)}` })),
        signal,
      ),
    );
    return {};
  }

  /** Its messages, and in Deleted Items the folders too, as Outlook does. */
  async emptyMailbox(
    mailboxId: MailboxId,
    signal?: AbortSignal,
  ): Promise<{ readonly deleted: number; readonly folders?: number }> {
    const wellKnown = await this.#wellKnownFolders();
    if (
      mailboxId !== wellKnown.get("deleteditems") &&
      mailboxId !== wellKnown.get("junkemail")
    )
      throw new MailError("provider", "Only Trash and Spam can be emptied.", {
        reason: "onlyTrashSpam",
      });
    let deleted = 0;
    for (;;) {
      const page = await this.#http.get<GraphPage<GraphMessage>>(
        `me/mailFolders/${enc(mailboxId)}/messages`,
        { $select: "id", $top: 200 },
        signal,
      );
      const ids = (page.value ?? []).map((message) => asMessageId(message.id));
      if (ids.length === 0) break;
      await this.deleteForever(ids, signal);
      deleted += ids.length;
    }
    if (mailboxId !== wellKnown.get("deleteditems")) return { deleted };
    const inside = await this.#foldersIn(mailboxId, signal);
    // A folder in Deleted Items goes for good, with everything in it.
    bodiesOrThrow(
      await this.#http.batch(
        inside
          .filter((folder) => folder.parentFolderId === mailboxId)
          .map(({ id }) => ({
            method: "DELETE",
            path: `me/mailFolders/${enc(id)}`,
          })),
        signal,
      ),
    );
    return { deleted, folders: inside.length };
  }

  /** The folders inside one, at any depth. */
  async #foldersIn(
    parent: string,
    signal: AbortSignal | undefined,
  ): Promise<GraphMailFolder[]> {
    const found: GraphMailFolder[] = [];
    let level = [parent];
    while (level.length > 0) {
      const inside = (
        await Promise.all(
          level.map(async (id) =>
            (
              await this.#all<GraphMailFolder>(
                `me/mailFolders/${enc(id)}/childFolders`,
                { $select: "id,parentFolderId,childFolderCount", $top: 250 },
                signal,
              )
            ).map((folder) => ({ ...folder, parentFolderId: id })),
          ),
        )
      ).flat();
      found.push(...inside);
      level = inside.flatMap((folder) =>
        (folder.childFolderCount ?? 0) > 0 ? [folder.id] : [],
      );
    }
    return found;
  }

  async saveDraft(
    draft: DraftInput,
    signal?: AbortSignal,
  ): Promise<{ readonly id: DraftId; readonly messageId: MessageId }> {
    if (draft.id !== undefined) {
      await this.#http.patch(
        `me/messages/${enc(draft.id)}`,
        draftFields(draft, this.#marks),
        signal,
      );
      await this.#syncAttachments(draft.id, draft.attachments, signal);
      return { id: draft.id, messageId: asMessageId(draft.id) };
    }
    const started = await this.#startDraft(draft, signal);
    const created = {
      id: asDraftId(started.id),
      messageId: asMessageId(started.id),
    };
    try {
      if (started.original !== undefined)
        await this.#fillReply(started.id, started.original, draft, signal);
      await this.#syncAttachments(started.id, draft.attachments, signal);
    } catch (error) {
      // The next save goes on with this draft, or Drafts fills with copies.
      throw isMailError(error)
        ? new MailError(error.code, error.message, {
            cause: error,
            params: error.params,
            draft: created,
            ...(error.status === undefined ? {} : { status: error.status }),
            ...(error.reason === undefined ? {} : { reason: error.reason }),
          })
        : error;
    }
    return created;
  }

  async draftIdOf(
    messageId: MessageId,
    signal?: AbortSignal,
  ): Promise<DraftId | undefined> {
    try {
      const message = await this.#http.get<GraphMessage>(
        `me/messages/${enc(messageId)}`,
        { $select: "id,isDraft" },
        signal,
      );
      return message.isDraft ? asDraftId(message.id) : undefined;
    } catch (error) {
      if (isMailError(error, "not-found")) return undefined;
      throw error;
    }
  }

  async getDraft(id: DraftId, signal?: AbortSignal): Promise<Draft> {
    const { message: raw, attachments } = await this.#fetchMessage(
      asMessageId(id),
      signal,
    );
    const message = toMessage(raw, attachments);
    const [inReplyTo] = messageIds(
      headerOf(raw.internetMessageHeaders, "In-Reply-To"),
    );
    const html =
      message.body.html ??
      (message.body.text === undefined
        ? ""
        : `<div>${escapeHtml(message.body.text).replace(/\n/g, "<br>")}</div>`);
    const marker = parseSendAtMarker(propertyOf(raw, SEND_AT_PROPERTY));
    return {
      id,
      messageId: message.id,
      ...(marker
        ? {
            schedule: { sendAt: new Date(marker.sendAt), by: marker.by ?? "" },
          }
        : {}),
      ...(message.from ? { from: message.from } : {}),
      ...(message.replyTo.length ? { replyTo: message.replyTo } : {}),
      to: message.to,
      cc: message.cc,
      bcc: toAddresses(raw.bccRecipients),
      subject: message.subject,
      html,
      text: message.body.text ?? "",
      attachments: draftAttachments(message),
      threading: {
        ...(message.threadId === undefined
          ? {}
          : { threadId: message.threadId }),
        ...(inReplyTo ? { inReplyTo } : {}),
        references: message.references,
      },
    };
  }

  async deleteDraft(id: DraftId, signal?: AbortSignal): Promise<void> {
    this.#uploaded.delete(id);
    await this.#http.delete(`me/messages/${enc(id)}`, signal);
  }

  /**
   * Saves the final content and sends; the message keeps its id in Sent
   * Items. A draft with a time (a personal account's, now due) keeps it
   * until then, without the device that set it: if sending fails, it's
   * still scheduled.
   */
  async sendDraft(
    draft: DraftInput & { readonly id: DraftId },
    signal?: AbortSignal,
  ): Promise<SentDraft> {
    const { schedule, ...content } = draft;
    await this.saveDraft(
      schedule ? { ...content, schedule: { ...schedule, by: "" } } : content,
      signal,
    );
    return this.#send(content, signal);
  }

  /** Sends a saved draft. */
  async #send(
    draft: DraftInput & { readonly id: DraftId },
    signal: AbortSignal | undefined,
  ): Promise<{ readonly messageId: MessageId }> {
    try {
      await this.#http.post(`me/messages/${enc(draft.id)}/send`, undefined, {
        retry: false,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (graphErrorCode(error) === "ErrorSendAsDenied" && draft.from)
        throw new MailError(
          "provider",
          `Outlook didn’t allow sending as ${draft.from.address}.`,
          {
            cause: error,
            reason: "sendAsDenied",
            params: { address: draft.from.address },
          },
        );
      throw error;
    }
    this.#uploaded.delete(draft.id);
    return { messageId: asMessageId(draft.id) };
  }

  /**
   * Work and school accounts: sends the draft with a deferred send time,
   * so Exchange holds it in the Outbox until then (with action0 closed
   * too). Personal accounts: saves the draft with its time; action0 sends
   * it.
   */
  async scheduleDraft(
    draft: DraftInput & { readonly id: DraftId },
    schedule: Schedule,
    signal?: AbortSignal,
  ): Promise<{ readonly messageId: MessageId }> {
    if (this.#marks) {
      const { messageId } = await this.saveDraft(
        { ...draft, schedule },
        signal,
      );
      return { messageId };
    }
    const { schedule: _schedule, ...content } = draft;
    await this.saveDraft(content, signal);
    await this.#http.patch(
      `me/messages/${enc(draft.id)}`,
      {
        singleValueExtendedProperties: [
          { id: DEFERRED_SEND, value: schedule.sendAt.toISOString() },
        ],
      },
      signal,
    );
    return this.#send(content, signal);
  }

  /**
   * A personal account's draft is saved without its time. A held mail
   * can't be changed while Exchange holds it: its content goes into a new
   * draft, and the held one is deleted (which takes it off the queue).
   */
  async unscheduleDraft(
    messageId: MessageId,
    signal?: AbortSignal,
  ): Promise<{ readonly id: DraftId; readonly messageId: MessageId }> {
    const {
      id: _id,
      messageId: _message,
      schedule: _schedule,
      ...content
    } = await this.getDraft(asDraftId(messageId), signal);
    if (this.#marks)
      return this.saveDraft({ ...content, id: asDraftId(messageId) }, signal);
    // A reply stays a reply (Outlook's createReply on the original).
    const draft = await this.saveDraft(content, signal);
    await this.#http.delete(`me/messages/${enc(messageId)}`, signal);
    return draft;
  }

  /** Scheduled drafts keep their time in a property (personal accounts). */
  get #marks(): boolean {
    return this.capabilities.scheduling === "drafts";
  }

  /**
   * Scheduled mail, soonest first: the Outbox's held mail (with its
   * deferred time), or the drafts marked with a time.
   */
  async #scheduled(
    search: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<MessageSummary[]> {
    const property = this.#marks ? SEND_AT_PROPERTY : DEFERRED_SEND;
    const messages = await this.#all<GraphMessage>(
      `me/mailFolders/${this.#marks ? "drafts" : "outbox"}/messages`,
      {
        $select: SUMMARY_SELECT,
        $expand: `singleValueExtendedProperties($filter=id eq '${property}')`,
        $top: 250,
      },
      signal,
      MAX_SCHEDULED,
    );
    const words = foldText(search ?? "")
      .split(/\s+/)
      .filter(Boolean);
    return messages
      .flatMap((message): MessageSummary[] => {
        // A held mail's deferred time, or a draft's marker.
        const marker = parseSendAtMarker(propertyOf(message, property));
        if (!marker) return [];
        const summary = toMessageSummary(message);
        const text = foldText(
          [
            summary.subject,
            summary.snippet,
            ...summary.to.flatMap((to) => [to.name ?? "", to.address]),
          ].join(" "),
        );
        if (!words.every((word) => text.includes(word))) return [];
        return [
          {
            ...summary,
            sendAt: marker.sendAt,
            ...(marker.by ? { scheduledBy: marker.by } : {}),
          },
        ];
      })
      .sort((a, b) => (a.sendAt ?? "").localeCompare(b.sendAt ?? ""));
  }

  /** Into action0's Snoozed folder (made if needed), with the return time in its property. */
  async snooze(
    ids: readonly MessageId[],
    until: Date,
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    const folder = await this.#snoozedFolder(signal, true);
    if (folder === undefined) return {};
    await this.#patchAll(
      ids,
      {
        singleValueExtendedProperties: [
          { id: SNOOZE_PROPERTY, value: until.toISOString() },
        ],
      },
      signal,
    );
    return this.#moveAll(ids, folder, signal);
  }

  /**
   * Back into `to` (the Inbox by default), the time cleared; `back`: unread
   * and marked. It takes two requests: whichever fails, the mail must not
   * stay in the Snoozed folder without being due. Mail that comes back is
   * marked first (marked mail in that folder counts as due); taken out by
   * the user, it's moved first.
   */
  async unsnooze(
    ids: readonly MessageId[],
    { to, back }: { readonly to: MailboxId | null; readonly back: boolean },
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    const destination = to ?? "inbox";
    if (!back) {
      const moved = await this.#moveAll(ids, destination, signal);
      await this.clearBackFromSnooze(ids, signal);
      return moved;
    }
    await this.#patchAll(
      ids,
      {
        singleValueExtendedProperties: [{ id: SNOOZE_PROPERTY, value: "back" }],
        isRead: false,
      },
      signal,
    );
    return this.#moveAll(ids, destination, signal);
  }

  async clearBackFromSnooze(
    ids: readonly MessageId[],
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    await this.#patchAll(
      ids,
      { singleValueExtendedProperties: [{ id: SNOOZE_PROPERTY, value: "" }] },
      signal,
    );
    return {};
  }

  /** Outlook's Focused Inbox: each message's side (which trains Outlook). */
  async setFocus(
    ids: readonly MessageId[],
    focus: Focus,
    signal?: AbortSignal,
  ): Promise<MutationResult> {
    await this.#patchAll(ids, { inferenceClassification: focus }, signal);
    return {};
  }

  async listFocusRules(signal?: AbortSignal): Promise<readonly FocusRule[]> {
    return (await this.#focusOverrides(signal)).map((rule) => ({
      address: rule.senderEmailAddress.address,
      ...(rule.senderEmailAddress.name
        ? { name: rule.senderEmailAddress.name }
        : {}),
      focus: rule.classifyAs,
    }));
  }

  /** POST replaces a rule for the same address; removing needs its id. */
  async setFocusRule(
    address: string,
    focus: Focus | null,
    signal?: AbortSignal,
  ): Promise<void> {
    if (focus !== null) {
      // Safe to retry: a second POST replaces the first.
      await this.#http.post(
        "me/inferenceClassification/overrides",
        { classifyAs: focus, senderEmailAddress: { address } },
        signal ? { signal } : {},
      );
      return;
    }
    const wanted = address.toLowerCase();
    const rule = (await this.#focusOverrides(signal)).find(
      (candidate) =>
        candidate.senderEmailAddress.address.toLowerCase() === wanted,
    );
    if (rule)
      await this.#http.delete(
        `me/inferenceClassification/overrides/${enc(rule.id)}`,
        signal,
      );
  }

  #focusOverrides(
    signal: AbortSignal | undefined,
  ): Promise<GraphFocusOverride[]> {
    return this.#all<GraphFocusOverride>(
      "me/inferenceClassification/overrides",
      {},
      signal,
    );
  }

  /** The Snoozed folder's id (made first if `create` and it's missing). */
  async #snoozedFolder(
    signal: AbortSignal | undefined,
    create: boolean,
  ): Promise<string | undefined> {
    if (this.#snoozedId !== undefined) return this.#snoozedId;
    const { value = [] } = await this.#http.get<GraphPage<GraphMailFolder>>(
      "me/mailFolders",
      {
        $filter: `displayName eq '${SNOOZED_FOLDER.replace(/'/g, "''")}'`,
        $select: "id,displayName",
      },
      signal,
    );
    let id = value.find((folder) => folder.displayName === SNOOZED_FOLDER)?.id;
    if (id === undefined && create)
      id = (
        await this.#http.post<GraphMailFolder>(
          "me/mailFolders",
          { displayName: SNOOZED_FOLDER },
          { retry: false, ...(signal ? { signal } : {}) },
        )
      ).id;
    if (id !== undefined) this.#snoozedId = id;
    return id;
  }

  /** PATCHes every message the same way (batched). */
  async #patchAll(
    ids: readonly MessageId[],
    body: object,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    bodiesOrThrow(
      await this.#http.batch(
        ids.map((id) => ({
          method: "PATCH",
          path: `me/messages/${enc(id)}`,
          body,
        })),
        signal,
      ),
    );
  }

  /** The Snoozed folder's messages, back soonest first. */
  async #snoozedMessages(
    folder: MailboxId,
    search: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<MessageSummary[]> {
    const text = search?.trim();
    const messages = await this.#all<GraphMessage>(
      `me/mailFolders/${enc(folder)}/messages`,
      {
        $select: SUMMARY_SELECT,
        $expand: SNOOZE_EXPAND,
        $top: 250,
        ...(text ? { $search: searchValue(text) } : {}),
      },
      signal,
      MAX_SCHEDULED,
    );
    return messages
      .map(toMessageSummary)
      .sort((a, b) =>
        (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? ""),
      );
  }

  /** Inbox mail that came back from snooze (its property says "back"). */
  async #backFromSnooze(
    limit: number,
    signal: AbortSignal | undefined,
  ): Promise<Page<MessageSummary>> {
    const page = await this.#http.get<GraphPage<GraphMessage>>(
      "me/mailFolders/inbox/messages",
      {
        $select: SUMMARY_SELECT,
        $expand: SNOOZE_EXPAND,
        $top: limit,
        $filter: `singleValueExtendedProperties/Any(ep: ep/id eq '${SNOOZE_PROPERTY}' and ep/value eq 'back')`,
      },
      signal,
    );
    return { items: (page.value ?? []).map(toMessageSummary) };
  }

  /** Sent as MIME through `sendMail`, which keeps a copy in Sent Items. */
  async sendCalendarMail(
    mail: CalendarMail,
    signal?: AbortSignal,
  ): Promise<void> {
    const mime = buildMessage({ ...mail, cc: [], bcc: [], date: new Date() });
    await this.#http.postText(
      "me/sendMail",
      encodeBase64(new TextEncoder().encode(mime)),
      "text/plain",
      signal,
    );
  }

  /** People you correspond with (Microsoft's People list), best first. */
  async searchContacts(
    query: string,
    signal?: AbortSignal,
  ): Promise<readonly EmailAddress[]> {
    try {
      const page = await this.#http.get<GraphPage<GraphPerson>>(
        "me/people",
        {
          $search: searchValue(query),
          $top: 10,
          $select: "displayName,scoredEmailAddresses",
        },
        signal,
      );
      return (page.value ?? []).flatMap((person) => {
        const name = person.displayName?.trim();
        return (person.scoredEmailAddresses ?? []).flatMap(({ address }) =>
          address
            ? [{ ...(name && name !== address ? { name } : {}), address }]
            : [],
        );
      });
    } catch (error) {
      if (isMailError(error) && (error.status === 403 || error.status === 400))
        throw new MailError(
          "unavailable",
          "Microsoft’s list of people isn’t available for this account.",
          { status: error.status, cause: error, reason: "peopleUnavailable" },
        );
      throw error;
    }
  }

  async changesSince(
    token: SyncToken | undefined,
    signal?: AbortSignal,
  ): Promise<ChangeSet> {
    const state = token === undefined ? undefined : parseState(token);
    if (state === undefined)
      return this.#startOver(signal, token !== undefined);
    const links = new Map(Object.entries(state.folders));
    const present = new Set<string>();
    const removed = new Set<string>();
    let treeChanged = false;
    let tree = state.tree;

    const results = await this.#http.batch<GraphPage<GraphMessage>>(
      [
        ...[...links.values()].map((link): BatchRequest => ({
          method: "GET",
          path: relativePath(link),
        })),
        { method: "GET", path: relativePath(tree) },
      ],
      signal,
    );
    const folderIds = [...links.keys()];
    const internal = internalIds(await this.#wellKnownFolders());
    for (const [index, result] of results.entries()) {
      const folderId = folderIds[index];
      if (!result.ok) {
        // A folder that's gone (or whose sync state expired): rebuild.
        if (result.error.code === "not-found" || result.error.status === 410) {
          treeChanged = true;
          if (folderId !== undefined) links.delete(folderId);
          continue;
        }
        throw result.error;
      }
      const { values, link } = await this.#finishRound(result.body, signal);
      if (folderId === undefined) {
        tree = link;
        // New or deleted folders; renames and counts just refresh the tree.
        if (
          values.some(
            (folder) =>
              !internal.has(folder.id) &&
              (folder["@removed"] !== undefined || !links.has(folder.id)),
          )
        )
          treeChanged = true;
        continue;
      }
      links.set(folderId, link);
      for (const message of values) {
        if (message["@removed"]) removed.add(message.id);
        else present.add(message.id);
      }
    }

    if (treeChanged) {
      // New folders start being tracked; vanished ones are dropped.
      const current = folderIdsOf(await this.listMailboxes(signal));
      for (const id of links.keys())
        if (!current.includes(asMailboxId(id))) links.delete(id);
      await Promise.all(
        current
          .filter((id) => !links.has(id))
          .map(async (id) => {
            links.set(id, await this.#startFolder(id, signal));
          }),
      );
    }

    const touched = [...new Set([...present, ...removed])];
    if (touched.length > MAX_CHANGES) return this.#startOver(signal, true);
    const summaries = await this.#http.batch<GraphMessage>(
      touched.map((id) => ({
        method: "GET",
        path: `me/messages/${enc(id)}?${new URLSearchParams({
          $select: SUMMARY_SELECT,
          $expand: SNOOZE_EXPAND,
        }).toString()}`,
      })),
      signal,
    );
    const changes: MailChange[] = [];
    const created: [id: string, at: number][] = [];
    for (const [index, result] of summaries.entries()) {
      const id = touched[index] ?? "";
      if (!result.ok) {
        if (result.error.code !== "not-found") throw result.error;
        changes.push({ kind: "removed", id: asMessageId(id) });
        continue;
      }
      const message = toMessageSummary(result.body);
      const at = Date.parse(result.body.createdDateTime ?? "") || 0;
      created.push([id, at]);
      const isNew =
        present.has(id) &&
        !removed.has(id) &&
        at > 0 &&
        at >= state.since - LATE_MS &&
        state.recent[id] === undefined;
      changes.push({ kind: isNew ? "added" : "updated", message });
    }
    return {
      token: stateToken({
        ...this.#known(state, created),
        folders: Object.fromEntries(links),
        tree,
      }),
      reset: false,
      changes,
    };
  }

  async createMailbox(
    { name, parentId, kind, color }: NewMailbox,
    signal?: AbortSignal,
  ): Promise<Mailbox> {
    if (kind === "label") return this.#createCategory(name, color, signal);
    const leaf = checkedName(name);
    if (parentId !== undefined && isViewId(parentId))
      throw notAFolder(parentId);
    const wellKnown = await this.#wellKnownFolders();
    try {
      const folder = await this.#http.post<GraphMailFolder>(
        parentId === undefined
          ? "me/mailFolders"
          : `me/mailFolders/${enc(parentId)}/childFolders`,
        { displayName: leaf },
        { retry: false, ...(signal ? { signal } : {}) },
      );
      return toMailbox(folder, wellKnown);
    } catch (error) {
      throw folderNameError(error, leaf);
    }
  }

  async updateMailbox(
    id: MailboxId,
    change: MailboxChange,
    signal?: AbortSignal,
  ): Promise<Mailbox> {
    const category = categoryName(id);
    if (category !== undefined)
      return this.#updateCategory(category, change, signal);
    const { name, parentId } = change;
    const wellKnown = await this.#userFolder(id);
    const leaf = name === undefined ? undefined : checkedName(name);
    if (parentId === id)
      throw new MailError("provider", "A folder can’t go inside itself.", {
        reason: "folderInsideItself",
      });
    if (parentId !== undefined && parentId !== null && isViewId(parentId))
      throw notAFolder(parentId);
    try {
      if (leaf !== undefined)
        await this.#http.patch(
          `me/mailFolders/${enc(id)}`,
          { displayName: leaf },
          signal,
        );
      if (parentId !== undefined)
        await this.#http.post(
          `me/mailFolders/${enc(id)}/move`,
          {
            destinationId:
              parentId ?? wellKnown.get(ROOT_FOLDER) ?? ROOT_FOLDER,
          },
          signal ? { signal } : {},
        );
    } catch (error) {
      if (graphErrorCode(error) === "ErrorMoveCopyFailed")
        throw new MailError("provider", "A folder can’t go inside itself.", {
          cause: error,
          reason: "folderInsideItself",
        });
      throw folderNameError(error, leaf ?? "");
    }
    const folder = await this.#http.get<GraphMailFolder>(
      `me/mailFolders/${enc(id)}`,
      { $select: FOLDER_SELECT },
      signal,
    );
    return toMailbox(folder, wellKnown);
  }

  /**
   * Like Outlook: the folder and its mail move to Deleted Items (where they
   * can be restored). A folder that's already there is deleted.
   */
  async deleteMailbox(id: MailboxId, signal?: AbortSignal): Promise<void> {
    const category = categoryName(id);
    if (category !== undefined) {
      // Like Outlook: it leaves the list; mail keeps the name.
      const { id: categoryId } = await this.#category(category, signal);
      await this.#http.delete(
        `me/outlook/masterCategories/${enc(categoryId)}`,
        signal,
      );
      return;
    }
    const wellKnown = await this.#userFolder(id);
    const trash = wellKnown.get("deleteditems");
    const folder = await this.#http.get<GraphMailFolder>(
      `me/mailFolders/${enc(id)}`,
      { $select: "id,parentFolderId" },
      signal,
    );
    if (trash === undefined || folder.parentFolderId === trash) {
      await this.#http.delete(`me/mailFolders/${enc(id)}`, signal);
      return;
    }
    await this.#http.post(
      `me/mailFolders/${enc(id)}/move`,
      { destinationId: "deleteditems" },
      signal ? { signal } : {},
    );
  }

  /** A new category with one of Outlook's colours. */
  async #createCategory(
    name: string,
    color: MailboxColor | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Mailbox> {
    const displayName = name.trim();
    if (!displayName)
      throw new MailError("provider", "A category needs a name.", {
        reason: "categoryNeedsName",
      });
    try {
      const created = await this.#http.post<GraphCategory>(
        "me/outlook/masterCategories",
        { displayName, color: presetOf(color) },
        { retry: false, ...(signal ? { signal } : {}) },
      );
      return toCategory(created, 0);
    } catch (error) {
      if (error instanceof MailError && error.status === 409)
        throw new MailError("provider", "That category exists already.", {
          cause: error,
          reason: "categoryExists",
          params: { name: displayName },
        });
      throw error;
    }
  }

  /** Changes a category's colour (the only thing Graph can change). */
  async #updateCategory(
    name: string,
    { name: newName, color, parentId }: MailboxChange,
    signal: AbortSignal | undefined,
  ): Promise<Mailbox> {
    if (newName !== undefined && newName !== name)
      throw new MailError("provider", "Outlook can’t rename categories.", {
        reason: "categoryRename",
      });
    if (parentId !== undefined && parentId !== null) throw notAFolder(parentId);
    const category = await this.#category(name, signal);
    const updated =
      color === undefined
        ? category
        : await this.#http.patch<GraphCategory>(
            `me/outlook/masterCategories/${enc(category.id)}`,
            { color: presetOf(color) },
            signal,
          );
    return toCategory(updated, undefined);
  }

  /** The category with a name. */
  async #category(
    name: string,
    signal: AbortSignal | undefined,
  ): Promise<GraphCategory> {
    const { value = [] } = await this.#http.get<GraphPage<GraphCategory>>(
      "me/outlook/masterCategories",
      undefined,
      signal,
    );
    const found = value.find((category) => category.displayName === name);
    if (!found) throw notACategory(name);
    return found;
  }

  oneClickUnsubscribe(url: string, signal?: AbortSignal): Promise<void> {
    return sendOneClickUnsubscribe(url, this.#fetch, signal);
  }

  /** The account's own address and the ones added in action0. */
  async listSenders(signal?: AbortSignal): Promise<readonly Sender[]> {
    return this.#senders().list(await this.#own(signal));
  }

  async saveSenders(
    senders: readonly SenderSettings[],
    catchAll: readonly string[],
    signal?: AbortSignal,
  ): Promise<void> {
    this.#senders().save(await this.#own(signal), senders, catchAll);
  }

  catchAllDomains(): Promise<readonly string[]> {
    return Promise.resolve(this.#senders().catchAll());
  }

  /** Kept in this browser: Graph can't read or write Outlook's signatures. */
  updateSignature(address: string, html: string): Promise<void> {
    this.#senders().updateSignature(address, html);
    return Promise.resolve();
  }

  /** The signed-in mailbox's address and name, asked once (`signal` only ends this wait). */
  #own(signal?: AbortSignal): Promise<OwnAddress> {
    if (this.#me) return waitFor(this.#me, signal);
    const own = this.#http
      .get<GraphUser>("me", { $select: "displayName,mail,userPrincipalName" })
      .then((me): OwnAddress => {
        const address = me.mail ?? me.userPrincipalName ?? "";
        const name = me.displayName?.trim();
        return name ? { address, name } : { address };
      });
    this.#me = own;
    // Asked again next time if it failed.
    own.catch(() => {
      if (this.#me === own) this.#me = undefined;
    });
    return waitFor(own, signal);
  }

  #senders(): SenderStore {
    return this.#options.senders ?? NO_SENDERS;
  }

  /** Folder ids by well-known name, resolved once. */
  #wellKnownFolders(): Promise<WellKnownFolders> {
    this.#wellKnown ??= this.#http
      .batch<GraphMailFolder>(
        WELL_KNOWN_NAMES.map((name) => ({
          method: "GET",
          path: `me/mailFolders/${name}?$select=id`,
        })),
      )
      .then((results) => {
        const found = new Map<string, string>();
        for (const [index, result] of results.entries()) {
          const name = WELL_KNOWN_NAMES[index];
          if (name === undefined) continue;
          // A missing folder (e.g. no Archive yet) is fine; anything else isn't.
          if (result.ok) found.set(name, result.body.id);
          else if (result.error.code !== "not-found") throw result.error;
        }
        return found;
      })
      .catch((error: unknown) => {
        this.#wellKnown = undefined;
        throw error;
      });
    return this.#wellKnown;
  }

  /** Throws unless `id` is one of the user's own folders. */
  async #userFolder(id: MailboxId): Promise<WellKnownFolders> {
    if (isViewId(id)) throw notAFolder(id);
    const wellKnown = await this.#wellKnownFolders();
    if ([...wellKnown.values()].includes(id))
      throw new MailError("provider", "System folders can’t be changed.", {
        reason: "systemMailbox",
      });
    return wellKnown;
  }

  /** Keeps only what a view shows: no Deleted Items, Junk or internal folders (and for Flagged, flagged mail). */
  async #viewFilter(
    mailboxId: MailboxId,
  ): Promise<(message: MessageSummary) => boolean> {
    if (!isViewId(mailboxId)) return () => true;
    const wellKnown = await this.#wellKnownFolders();
    const focus = focusOfView(mailboxId);
    if (focus !== undefined) {
      const inbox = wellKnown.get("inbox");
      return (message) =>
        inbox !== undefined &&
        message.mailboxIds.includes(asMailboxId(inbox)) &&
        (message.focus ?? "focused") === focus;
    }
    const hidden = new Set([
      ...internalIds(wellKnown),
      ...["deleteditems", "junkemail"].flatMap((name) => {
        const id = wellKnown.get(name);
        return id === undefined ? [] : [id];
      }),
    ]);
    const flaggedOnly = mailboxId === FLAGGED_VIEW_ID;
    // A category: only mail that has it (searches can't filter on the server).
    const category = categoryName(mailboxId) !== undefined;
    return (message) =>
      !message.mailboxIds.some((id) => hidden.has(id)) &&
      (!flaggedOnly || message.flags.flagged) &&
      (!category || message.mailboxIds.includes(mailboxId));
  }

  /** Every search match the mailbox shows (up to {@link MAX_SORTED_RESULTS}). */
  async #matches(
    mailboxId: MailboxId,
    text: string,
    keep: (message: MessageSummary) => boolean,
    signal: AbortSignal | undefined,
  ): Promise<MessageSummary[]> {
    return (
      await this.#all<GraphMessage>(
        messagesPath(mailboxId),
        {
          $search: searchValue(text),
          $select: SUMMARY_SELECT,
          $expand: SNOOZE_EXPAND,
          $top: 250,
        },
        signal,
        MAX_SORTED_RESULTS,
      )
    )
      .map(toMessageSummary)
      .filter(keep);
  }

  /**
   * Conversation ids of a mailbox (or of the search matches in it), sorted
   * by their newest message there: newest or oldest first. For Focused and
   * Other the whole Inbox is looked at, since a conversation is on the side
   * of its newest message there, whatever the others say.
   */
  async #conversationOrder(
    mailboxId: MailboxId,
    text: string | undefined,
    order: MessageOrder,
    keep: (message: MessageSummary) => boolean,
    signal: AbortSignal | undefined,
  ): Promise<string[]> {
    const focus = text ? undefined : focusOfView(mailboxId);
    const listed = focus === undefined ? mailboxId : INBOX;
    const messages = text
      ? await this.#matches(mailboxId, text, keep, signal)
      : (
          await this.#all<GraphMessage>(
            this.#listUrl(listed, "oldest", ORDER_SELECT, MAX_PAGE_SIZE),
            {},
            signal,
            MAX_OLDEST_SCAN,
          )
        )
          .map(toMessageSummary)
          .filter(focus === undefined ? keep : () => true);
    const newest = new Map<string, MessageSummary>();
    for (const message of messages) {
      const id = conversationOf(message);
      const known = newest.get(id);
      if (known === undefined || message.receivedAt > known.receivedAt)
        newest.set(id, message);
    }
    const sorted = [...newest]
      .filter(([, message]) => focus === undefined || keep(message))
      .sort(([, a], [, b]) => a.receivedAt.localeCompare(b.receivedAt));
    if (order === "newest") sorted.reverse();
    return sorted.map(([id]) => id);
  }

  /**
   * One page of a folder's or view's messages as Graph has them, by date
   * (see {@link DateCursor}). Any other cursor is a Graph link to follow
   * (searches, which Graph can't list by date).
   */
  async #listPage(
    mailboxId: MailboxId,
    order: MessageOrder,
    limit: number,
    cursor: Cursor | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{
    readonly messages: readonly GraphMessage[];
    readonly next: Cursor | undefined;
  }> {
    const get = (url: URL) =>
      this.#http.get<GraphPage<GraphMessage>>(url, undefined, signal);
    if (cursor !== undefined && !cursor.startsWith(DATE_CURSOR)) {
      const page = await get(new URL(cursor));
      const link = page["@odata.nextLink"];
      return {
        messages: page.value ?? [],
        next: link === undefined ? undefined : asCursor(link),
      };
    }
    const from = cursor === undefined ? undefined : parseDateCursor(cursor);
    const seen = new Set(from?.seen);
    const top = Math.min(limit + seen.size, MAX_PAGE_SIZE);
    let page = await get(
      this.#listUrl(mailboxId, order, SUMMARY_SELECT, top, from?.at),
    );
    for (;;) {
      const messages = (page.value ?? []).filter(({ id }) => !seen.has(id));
      const link = page["@odata.nextLink"];
      const last = messages.at(-1);
      if (link === undefined) return { messages, next: undefined };
      if (last) {
        const at = secondOf(last);
        return {
          messages,
          next:
            at === undefined
              ? asCursor(link)
              : dateCursor({
                  at,
                  seen: [
                    ...(at === from?.at ? seen : []),
                    ...messages.flatMap((message) =>
                      secondOf(message) === at ? [message.id] : [],
                    ),
                  ],
                }),
        };
      }
      // Only messages shown before, all of the same second.
      page = await get(new URL(link));
    }
  }

  /**
   * One page of sorted results kept as a snapshot. Cursors are
   * `snapshot:<key>:<offset>`; a snapshot that's gone (e.g. after a reload)
   * is collected again and paging continues at the offset.
   */
  async #snapshotPage<T, R>(
    cursor: Cursor | undefined,
    limit: number,
    collect: () => Promise<readonly T[]>,
    load: (slice: readonly T[]) => Promise<readonly R[]>,
  ): Promise<Page<R>> {
    const [, oldKey = "", offsetText = "0"] = cursor?.startsWith("snapshot:")
      ? cursor.split(":")
      : [];
    let key = oldKey;
    let items = this.#snapshots.get(key) as readonly T[] | undefined;
    if (items === undefined) {
      items = await collect();
      key = String(this.#nextSnapshot++);
      this.#snapshots.set(key, items);
      for (const old of this.#snapshots.keys()) {
        if (this.#snapshots.size <= MAX_SNAPSHOTS) break;
        this.#snapshots.delete(old);
      }
    }
    const offset = Number(offsetText) || 0;
    const end = offset + limit;
    return {
      items: await load(items.slice(offset, end)),
      ...(end < items.length
        ? { nextCursor: asCursor(`snapshot:${key}:${String(end)}`) }
        : {}),
    };
  }

  /** The listing of a folder or view by date, from the second `at` on. */
  #listUrl(
    mailboxId: MailboxId,
    order: MessageOrder,
    select: string,
    top: number,
    at?: string,
  ): URL {
    const filter = viewFilterOf(mailboxId);
    // Graph gives whole seconds, but compares fractions: newest first goes
    // on below the next second, or mail of the same one would be left out.
    const from =
      at === undefined
        ? undefined
        : order === "oldest"
          ? `receivedDateTime ge ${at}`
          : `receivedDateTime lt ${isoSecond(Date.parse(at) + 1000)}`;
    const conditions = [
      // Graph wants the $orderby property in $filter too, and first.
      from ??
        (filter === undefined
          ? undefined
          : "receivedDateTime ge 1900-01-01T00:00:00Z"),
      filter,
    ].filter((condition) => condition !== undefined);
    return this.#http.url(messagesPath(mailboxId), {
      $select: select,
      $top: top,
      $expand: SNOOZE_EXPAND,
      $orderby: `receivedDateTime ${order === "oldest" ? "asc" : "desc"}`,
      ...(conditions.length === 0 ? {} : { $filter: conditions.join(" and ") }),
    });
  }

  /**
   * Conversations with all their messages (every folder), as summaries,
   * oldest first; batched. `known` messages complete them (a message without
   * a conversation id is a conversation of its own).
   */
  async #threadSummaries(
    ids: readonly string[],
    signal: AbortSignal | undefined,
    known: readonly MessageSummary[] = [],
  ): Promise<Map<string, ThreadSummary>> {
    const results = await this.#http.batch<GraphPage<GraphMessage>>(
      ids.map((id) => ({
        method: "GET",
        path: `me/messages?${new URLSearchParams({
          $filter: conversationFilter(id),
          $select: SUMMARY_SELECT,
          $expand: SNOOZE_EXPAND,
          $top: String(MAX_THREAD_MESSAGES),
        }).toString()}`,
      })),
      signal,
    );
    const threads = new Map<string, ThreadSummary>();
    for (const [index, id] of ids.entries()) {
      const result = results[index];
      if (result && !result.ok) throw result.error;
      const messages = new Map<string, MessageSummary>();
      for (const message of known)
        if (conversationOf(message) === id) messages.set(message.id, message);
      for (const message of result?.body.value ?? [])
        messages.set(message.id, toMessageSummary(message));
      if (messages.size === 0) continue;
      threads.set(id, {
        id: asThreadId(id),
        messages: [...messages.values()].sort((a, b) =>
          a.receivedAt.localeCompare(b.receivedAt),
        ),
      });
    }
    return threads;
  }

  /** Every item of a collection, following `@odata.nextLink` (up to `max`). */
  async #all<T>(
    path: string | URL,
    params: QueryParams,
    signal: AbortSignal | undefined,
    max = Infinity,
  ): Promise<T[]> {
    const items: T[] = [];
    let page = await this.#http.get<GraphPage<T>>(path, params, signal);
    for (;;) {
      items.push(...(page.value ?? []));
      const next = page["@odata.nextLink"];
      if (next === undefined || items.length >= max) return items;
      page = await this.#http.get<GraphPage<T>>(
        new URL(next),
        undefined,
        signal,
      );
    }
  }

  async #fetchMessage(
    id: MessageId,
    signal: AbortSignal | undefined,
  ): Promise<{
    message: GraphMessage;
    attachments: readonly GraphAttachment[];
  }> {
    const [message, attachments] = await Promise.all([
      this.#http.get<GraphMessage>(
        `me/messages/${enc(id)}`,
        {
          $select: MESSAGE_SELECT,
          $expand: `singleValueExtendedProperties($filter=id eq '${SNOOZE_PROPERTY}'${
            this.#marks ? ` or id eq '${SEND_AT_PROPERTY}'` : ""
          })`,
        },
        signal,
      ),
      this.#all<GraphAttachment>(
        `me/messages/${enc(id)}/attachments`,
        { $select: ATTACHMENT_SELECT },
        signal,
      ),
    ]);
    return { message, attachments };
  }

  /** Moves messages (batched); the ids stay the same. */
  async #moveAll(
    ids: readonly MessageId[],
    destinationId: string,
    signal: AbortSignal | undefined,
  ): Promise<MutationResult> {
    const results = await this.#http.batch(
      ids.map((id) => ({
        method: "POST",
        path: `me/messages/${enc(id)}/move`,
        body: { destinationId },
      })),
      signal,
    );
    const failed = results.find(
      (result): result is Extract<BatchResult<unknown>, { ok: false }> =>
        !result.ok,
    );
    if (failed) {
      // Not found is the message, or the folder: a mailbox may have none.
      if (
        destinationId === "archive" &&
        failed.error.code === "not-found" &&
        !(await this.#hasArchive(signal))
      )
        throw new MailError("provider", "This mailbox has no Archive folder.", {
          cause: failed.error,
          reason: "noArchiveFolder",
        });
      throw failed.error;
    }
    return {};
  }

  /** Asks for the Archive folder; false only if Outlook says there's none. */
  async #hasArchive(signal: AbortSignal | undefined): Promise<boolean> {
    try {
      await this.#http.get("me/mailFolders/archive", { $select: "id" }, signal);
      return true;
    } catch (error) {
      return !(isMailError(error) && error.code === "not-found");
    }
  }

  /**
   * Creates a draft, without its files. A reply starts from Outlook's
   * `createReply` on the original (found by its Message-ID), so the
   * conversation and threading headers are right; `original` then says that
   * its content still has to be replaced ({@link #fillReply}).
   */
  async #startDraft(
    draft: DraftInput,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly id: string; readonly original?: string }> {
    const options = { retry: false, ...(signal ? { signal } : {}) };
    const inReplyTo = draft.threading?.inReplyTo;
    const original =
      inReplyTo === undefined
        ? undefined
        : await this.#findByMessageId(inReplyTo, signal);
    if (original === undefined) {
      const created = await this.#http.post<GraphMessage>(
        "me/messages",
        draftFields(draft, this.#marks),
        options,
      );
      return { id: created.id };
    }
    // Forwards start as Outlook's forwards, so the original shows
    // "Forwarded" once sent (and they carry its attachments already).
    const created = await this.#http.post<GraphMessage>(
      `me/messages/${enc(original)}/${draft.threading?.forward ? "createForward" : "createReply"}`,
      undefined,
      options,
    );
    return { id: created.id, original };
  }

  /** The content of a reply or forward that Outlook started. */
  async #fillReply(
    id: string,
    original: string,
    draft: DraftInput,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    await this.#http.patch(
      `me/messages/${enc(id)}`,
      draftFields(draft, this.#marks),
      signal,
    );
    if (draft.threading?.forward)
      await this.#reuseCopies(id, original, draft.attachments, signal);
  }

  /**
   * Outlook copies the original's attachments into a forward: the parts of
   * the original that are still wanted use those copies (by name and size)
   * instead of being uploaded again.
   */
  async #reuseCopies(
    draftId: string,
    original: string,
    wanted: readonly OutgoingAttachment[],
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const copies = await this.#all<GraphAttachment>(
      `me/messages/${enc(draftId)}/attachments`,
      { $select: "id,name,size" },
      signal,
    );
    const uploaded = this.#uploaded.get(draftId) ?? new Map<string, string>();
    this.#uploaded.set(draftId, uploaded);
    const taken = new Set<string>();
    for (const part of wanted) {
      if (part.source?.messageId !== original) continue;
      const copy = copies.find(
        (attachment) =>
          !taken.has(attachment.id) &&
          attachment.name === part.filename &&
          attachment.size === part.size,
      );
      if (!copy) continue;
      taken.add(copy.id);
      uploaded.set(part.id, copy.id);
    }
  }

  async #findByMessageId(
    internetMessageId: string,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const page = await this.#http.get<GraphPage<GraphMessage>>(
      "me/messages",
      {
        $filter: `internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`,
        $select: "id",
        $top: 1,
      },
      signal,
    );
    return page.value?.[0]?.id;
  }

  /**
   * Makes the draft's attachments match `wanted`: removes the others and
   * uploads what isn't there yet (files this provider uploaded before, and
   * the draft's own parts, aren't uploaded again). Attachments the model
   * leaves out (links to OneDrive files) stay: nobody asked to remove them.
   */
  async #syncAttachments(
    draftId: string,
    wanted: readonly OutgoingAttachment[],
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const path = `me/messages/${enc(draftId)}/attachments`;
    const onServer = await this.#all<GraphAttachment>(
      path,
      { $select: "id,name,size" },
      signal,
    );
    const serverIds = new Set(onServer.map((attachment) => attachment.id));
    const uploaded = this.#uploaded.get(draftId) ?? new Map<string, string>();
    this.#uploaded.set(draftId, uploaded);

    const keep = new Set<string>();
    const missing: OutgoingAttachment[] = [];
    for (const part of wanted) {
      const existing =
        part.source?.messageId === draftId
          ? part.source.attachmentId
          : uploaded.get(part.id);
      if (existing !== undefined && serverIds.has(existing)) keep.add(existing);
      else missing.push(part);
    }

    bodiesOrThrow(
      await this.#http.batch(
        onServer
          .filter(
            (attachment) =>
              !keep.has(attachment.id) &&
              toAttachmentInfo(attachment) !== undefined,
          )
          .map((attachment) => ({
            method: "DELETE",
            path: `${path}/${enc(attachment.id)}`,
          })),
        signal,
      ),
    );
    for (const part of missing) {
      const id = await this.#upload(draftId, part, signal);
      if (id !== undefined) uploaded.set(part.id, id);
    }

    // Upload sessions don't say the new attachment's id: match by name.
    const unmatched = missing.filter((part) => !uploaded.has(part.id));
    if (unmatched.length === 0) return;
    const known = new Set([...keep, ...uploaded.values()]);
    const now = await this.#all<GraphAttachment>(
      path,
      { $select: "id,name,size" },
      signal,
    );
    for (const part of unmatched) {
      const match = now.find(
        (attachment) =>
          !known.has(attachment.id) && attachment.name === part.filename,
      );
      if (match) {
        uploaded.set(part.id, match.id);
        known.add(match.id);
      }
    }
  }

  /** Uploads one file; resolves to its attachment id when Graph says it. */
  async #upload(
    draftId: string,
    part: OutgoingAttachment,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const blob = await this.#bytesOf(part, signal);
    const options = { retry: false, ...(signal ? { signal } : {}) };
    const inline =
      part.contentId === undefined ? {} : { contentId: part.contentId };
    const path = `me/messages/${enc(draftId)}/attachments`;
    if (blob.size <= SMALL_ATTACHMENT_BYTES) {
      const created = await this.#http.post<GraphAttachment>(
        path,
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: part.filename,
          contentType: part.mimeType,
          contentBytes: encodeBase64(new Uint8Array(await blob.arrayBuffer())),
          isInline: part.contentId !== undefined,
          ...inline,
        },
        options,
      );
      return created.id;
    }
    const session = await this.#http.post<GraphUploadSession>(
      `${path}/createUploadSession`,
      {
        AttachmentItem: {
          attachmentType: "file",
          name: part.filename,
          size: blob.size,
          contentType: part.mimeType,
          isInline: part.contentId !== undefined,
          ...inline,
        },
      },
      options,
    );
    for (let start = 0; start < blob.size; start += UPLOAD_CHUNK_BYTES) {
      try {
        await this.#http.putChunk(
          session.uploadUrl,
          blob.slice(start, start + UPLOAD_CHUNK_BYTES),
          { start, total: blob.size },
          signal,
        );
      } catch (error) {
        if (!isMailError(error, "network")) throw error;
        // At the first chunk the browser may not be allowed to reach
        // Outlook's upload server at all; later, the connection dropped.
        throw new MailError(
          "provider",
          start === 0
            ? `“${part.filename}” couldn’t be uploaded: Outlook’s upload server didn’t answer.`
            : `The connection dropped while uploading “${part.filename}”.`,
          {
            cause: error,
            reason:
              start === 0
                ? "attachmentUploadBlocked"
                : "attachmentUploadInterrupted",
            params: { name: part.filename },
          },
        );
      }
    }
    return undefined;
  }

  /** An attachment's bytes: loaded already, or fetched from its message. */
  #bytesOf(part: OutgoingAttachment, signal?: AbortSignal): Promise<Blob> {
    if (part.content) return Promise.resolve(part.content);
    if (!part.source)
      return Promise.reject(
        new MailError("provider", `No content for "${part.filename}".`, {
          reason: "noContent",
          params: { name: part.filename },
        }),
      );
    return this.getAttachment(
      part.source.messageId,
      part.source.attachmentId,
      signal,
    );
  }

  /** A fresh token: a delta link per folder, no changes; `reset` asks callers to reload. */
  async #startOver(
    signal: AbortSignal | undefined,
    reset: boolean,
  ): Promise<ChangeSet> {
    // Before the links: whatever comes in between is in the lists anyway.
    const newest = await this.#http.get<GraphPage<GraphMessage>>(
      "me/messages",
      {
        $select: "id,createdDateTime",
        $orderby: "receivedDateTime desc",
        $top: MAX_RECENT / 2,
      },
      signal,
    );
    const known = this.#known(
      { since: 0, recent: {} },
      (newest.value ?? []).map(({ id, createdDateTime }) => [
        id,
        Date.parse(createdDateTime ?? "") || 0,
      ]),
    );
    const folders: Record<string, string> = {};
    const ids = folderIdsOf(await this.listMailboxes(signal));
    await Promise.all(
      ids.map(async (id) => {
        folders[id] = await this.#startFolder(id, signal);
      }),
    );
    const tree = await this.#roundLink(
      this.#http.url("me/mailFolders/delta", { $select: "id" }),
      signal,
    );
    return {
      token: stateToken({ ...known, folders, tree }),
      reset,
      changes: [],
    };
  }

  /**
   * What a token knows of the newest mail once `seen` was seen too. Dates
   * in the future (imported mail may have such) don't count, or nothing
   * would ever be new again.
   */
  #known(
    { since, recent }: Pick<DeltaState, "since" | "recent">,
    seen: readonly (readonly [id: string, at: number])[],
  ): Pick<DeltaState, "since" | "recent"> {
    const latest = this.#now() + 24 * 60 * 60 * 1000;
    const all = new Map([
      ...Object.entries(recent),
      ...seen.filter(([, at]) => at <= latest),
    ]);
    const newest = Math.max(since, ...all.values());
    return {
      since: newest,
      recent: Object.fromEntries(
        [...all]
          .filter(([, at]) => at >= newest - LATE_MS)
          .sort(([, a], [, b]) => b - a)
          .slice(0, MAX_RECENT),
      ),
    };
  }

  /** A delta link for a folder: changes of mail received in the last {@link DELTA_WINDOW_DAYS} days. */
  #startFolder(id: string, signal: AbortSignal | undefined): Promise<string> {
    const from = new Date(
      this.#now() - DELTA_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    return this.#roundLink(
      this.#http.url(`me/mailFolders/${enc(id)}/messages/delta`, {
        $select: "id",
        $filter: `receivedDateTime ge ${from}`,
      }),
      signal,
    );
  }

  /** Runs a whole delta round and returns its delta link. */
  async #roundLink(url: URL, signal: AbortSignal | undefined): Promise<string> {
    const first = await this.#http.get<GraphPage<GraphMessage>>(
      url,
      undefined,
      signal,
      "odata.maxpagesize=200",
    );
    return (await this.#finishRound(first, signal)).link;
  }

  /** Follows a delta round's next links; returns its entries and the new delta link. */
  async #finishRound(
    first: GraphPage<GraphMessage>,
    signal: AbortSignal | undefined,
  ): Promise<{ values: GraphMessage[]; link: string }> {
    const values = [...(first.value ?? [])];
    let page = first;
    for (;;) {
      const done = page["@odata.deltaLink"];
      if (done !== undefined) return { values, link: done };
      const next = page["@odata.nextLink"];
      if (next === undefined)
        throw new MailError("provider", "Outlook: a change list ended early.");
      page = await this.#http.get<GraphPage<GraphMessage>>(
        new URL(next),
        undefined,
        signal,
        "odata.maxpagesize=200",
      );
      values.push(...(page.value ?? []));
    }
  }
}

/** The Inbox, by the name Graph knows it by in every mailbox. */
const INBOX = asMailboxId("inbox");

/** An ISO time in whole seconds, as Graph writes them. */
function isoSecond(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
}

/** The second a message was received in, if Graph said. */
function secondOf(message: GraphMessage): string | undefined {
  const at = Date.parse(message.receivedDateTime ?? "");
  return Number.isNaN(at) ? undefined : isoSecond(at);
}

function dateCursor(cursor: DateCursor): Cursor {
  return asCursor(`${DATE_CURSOR}${JSON.stringify(cursor)}`);
}

function parseDateCursor(cursor: Cursor): DateCursor {
  return JSON.parse(cursor.slice(DATE_CURSOR.length)) as DateCursor;
}

/** The conversation a message belongs to (its own id if it has none). */
function conversationOf(message: MessageSummary): string {
  return message.threadId ?? message.id;
}

/**
 * Where a mailbox's messages are listed: a folder's own, the Inbox's for
 * Focused and Other, all mail for the other views.
 */
function messagesPath(mailboxId: MailboxId): string {
  if (focusOfView(mailboxId) !== undefined)
    return "me/mailFolders/inbox/messages";
  return isViewId(mailboxId)
    ? "me/messages"
    : `me/mailFolders/${enc(mailboxId)}/messages`;
}

/** `$filter` for the messages of a conversation. */
function conversationFilter(id: string): string {
  return `conversationId eq '${id.replace(/'/g, "''")}'`;
}

function notACategory(name: string): MailError {
  return new MailError("provider", `“${name}” is not a category.`, {
    reason: "notACategory",
    params: { name },
  });
}

/** What Graph filters a view's listing by (none for All mail). */
function viewFilterOf(mailboxId: MailboxId): string | undefined {
  if (mailboxId === FLAGGED_VIEW_ID) return "flag/flagStatus eq 'flagged'";
  const focus = focusOfView(mailboxId);
  if (focus !== undefined) return `inferenceClassification eq '${focus}'`;
  const category = categoryName(mailboxId);
  return category === undefined ? undefined : categoryFilter(category);
}

/** The OData filter for mail with a category. */
function categoryFilter(name: string): string {
  return `categories/any(c:c eq '${name.replace(/'/g, "''")}')`;
}

function notAFolder(id: string): MailError {
  return new MailError("provider", `“${id}” is not a folder.`, {
    reason: "notAFolder",
    params: { name: id },
  });
}

/** A clear message when Outlook refuses a folder name. */
function folderNameError(error: unknown, name: string): unknown {
  const code = graphErrorCode(error);
  if (
    isMailError(error) &&
    (error.status === 409 || code === "ErrorFolderExists")
  )
    return new MailError(
      "provider",
      `There’s already a folder called “${name}” here.`,
      {
        status: error.status ?? 409,
        cause: error,
        reason: "folderExists",
        params: { name },
      },
    );
  return error;
}

/** A Graph link as a path below {@link GRAPH_BASE} (for `$batch`). */
function relativePath(link: string): string {
  if (!link.startsWith(GRAPH_BASE))
    throw new MailError("provider", "Outlook: unexpected change link.");
  return link.slice(GRAPH_BASE.length);
}

function stateToken(state: DeltaState): SyncToken {
  return asSyncToken(JSON.stringify(state));
}

function parseState(token: SyncToken): DeltaState | undefined {
  let value: unknown;
  try {
    value = JSON.parse(token);
  } catch {
    return undefined; // Not one of ours: start over.
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { since, recent, tree, folders } = value as Record<string, unknown>;
  if (
    typeof since !== "number" ||
    typeof recent !== "object" ||
    recent === null ||
    typeof tree !== "string" ||
    typeof folders !== "object" ||
    folders === null
  )
    return undefined;
  const entries = Object.entries(folders);
  if (
    !entries.every(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    )
  )
    return undefined;
  return {
    since,
    recent: recent as DeltaState["recent"],
    tree,
    folders: Object.fromEntries(entries),
  };
}
