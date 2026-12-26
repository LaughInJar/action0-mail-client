import type { QueryKey } from "@tanstack/react-query";
import type {
  AccountId,
  AttachmentId,
  MailboxId,
  MessageId,
  ThreadId,
} from "../core/ids";
import type { CalendarId, DateRange } from "../core/calendar";
import type { MessageOrder } from "../core/provider";

/** Which message list: a mailbox's messages, or only those matching a search, by date. */
export interface ListSpec {
  readonly mailboxId: MailboxId;
  /** Provider search syntax; omitted (never blank) for the whole mailbox. */
  readonly search?: string;
  readonly order: MessageOrder;
}

/**
 * Query keys. The account comes first, so all data of an account can be
 * dropped with one `removeQueries({ queryKey: queryKeys.account(id) })`.
 */
export const queryKeys = {
  account: (accountId: AccountId) => ["acct", accountId] as const,
  mailboxes: (accountId: AccountId) =>
    ["acct", accountId, "mailboxes"] as const,
  /** Prefix of every list of a mailbox (all searches and orders). */
  messages: (accountId: AccountId, mailboxId: MailboxId) =>
    ["acct", accountId, "messages", mailboxId] as const,
  /** One list. The mailbox stays at index 3, see {@link listSpecOfKey}. */
  messageList: (accountId: AccountId, { mailboxId, search, order }: ListSpec) =>
    [
      "acct",
      accountId,
      "messages",
      mailboxId,
      { search: search ?? "", order },
    ] as const,
  /** Prefix of every conversation list of a mailbox. */
  threads: (accountId: AccountId, mailboxId: MailboxId) =>
    ["acct", accountId, "threads", mailboxId] as const,
  /** One conversation list; like {@link queryKeys.messageList}. */
  threadList: (accountId: AccountId, { mailboxId, search, order }: ListSpec) =>
    [
      "acct",
      accountId,
      "threads",
      mailboxId,
      { search: search ?? "", order },
    ] as const,
  thread: (accountId: AccountId, threadId: ThreadId) =>
    ["acct", accountId, "thread", threadId] as const,
  senders: (accountId: AccountId) => ["acct", accountId, "senders"] as const,
  /** The account's filters and automatic reply (memory only). */
  filters: (accountId: AccountId) => ["acct", accountId, "filters"] as const,
  /** Only the automatic reply, for the notice above the list (memory only). */
  autoReply: (accountId: AccountId) =>
    ["acct", accountId, "auto-reply"] as const,
  /** Focused Inbox sender rules (memory only). */
  focusRules: (accountId: AccountId) =>
    ["acct", accountId, "focus-rules"] as const,
  /** Mail a filter's conditions find, for "Also apply" (memory only). */
  filterMatches: (accountId: AccountId, conditions: unknown) =>
    ["acct", accountId, "filter-matches", conditions] as const,
  /** Domains whose every address is the user's (accounts with `editSenders`). */
  catchAll: (accountId: AccountId) => ["acct", accountId, "catchAll"] as const,
  message: (accountId: AccountId, messageId: MessageId) =>
    ["acct", accountId, "message", messageId] as const,
  /** A message's raw source ("Show original"): memory only. */
  rawMessage: (accountId: AccountId, messageId: MessageId) =>
    ["acct", accountId, "raw", messageId] as const,
  inlineImages: (accountId: AccountId, messageId: MessageId) =>
    ["acct", accountId, "inline-images", messageId] as const,
  attachment: (
    accountId: AccountId,
    messageId: MessageId,
    attachmentId: AttachmentId,
  ) => ["acct", accountId, "attachment", messageId, attachmentId] as const,
  /**
   * Everything of a calendar source: under its account (so it goes with
   * the account), or `["ics", key]` for iCal subscriptions.
   */
  calendarSource: (source: string) =>
    source.startsWith("ics:")
      ? (["ics", source] as const)
      : (["acct", source, "calendar"] as const),
  calendars: (source: string) =>
    [...queryKeys.calendarSource(source), "calendars"] as const,
  /** The colours (or categories) a source's events can have. */
  eventColors: (source: string) =>
    [...queryKeys.calendarSource(source), "colors"] as const,
  /** The files of an event, and the bytes of one (never persisted). */
  eventFiles: (source: string, eventId: string) =>
    [...queryKeys.calendarSource(source), "files", eventId] as const,
  eventFile: (source: string, eventId: string, fileId: string) =>
    [...queryKeys.eventFiles(source, eventId), fileId] as const,
  /** Prefix of every event list of a source. */
  calendarEvents: (source: string) =>
    [...queryKeys.calendarSource(source), "events"] as const,
  events: (source: string, calendarId: CalendarId, range: DateRange) =>
    [
      ...queryKeys.calendarEvents(source),
      calendarId,
      range.from,
      range.to,
    ] as const,
  invitation: (accountId: AccountId, uid: string) =>
    ["acct", accountId, "invitation", uid] as const,
  /** The provider's own reminder list (Outlook) for a range. */
  reminders: (source: string, range: DateRange) =>
    [
      ...queryKeys.calendarSource(source),
      "reminders",
      range.from,
      range.to,
    ] as const,
  /** An event read fresh for the editor (not persisted). */
  eventForEdit: (source: string, eventId: string) =>
    [...queryKeys.calendarSource(source), "edit", eventId] as const,
  /**
   * Everything of a contacts source (an account, or a calendar-only
   * CardDAV server's key): memory only.
   */
  contacts: (source: string) => ["acct", source, "address-book"] as const,
  /** A contact's picture as an object URL (memory only). */
  contactPhoto: (source: string, contactId: string) =>
    ["acct", source, "contact-photo", contactId] as const,
};

/**
 * The list a {@link queryKeys.messageList} or {@link queryKeys.threadList}
 * key stands for; undefined for other keys.
 */
export function listSpecOfKey(key: QueryKey): ListSpec | undefined {
  const [, , kind, mailboxId, view] = key;
  if (
    (kind !== "messages" && kind !== "threads") ||
    typeof mailboxId !== "string"
  )
    return undefined;
  const { search = "", order = "newest" } = (view ?? {}) as {
    search?: string;
    order?: MessageOrder;
  };
  return {
    mailboxId: mailboxId as MailboxId,
    order,
    ...(search ? { search } : {}),
  };
}
