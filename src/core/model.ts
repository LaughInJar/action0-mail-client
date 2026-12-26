/**
 * Provider-agnostic domain model.
 *
 * The mailbox model follows JMAP (RFC 8621): a message belongs to a *set* of
 * mailboxes, and each mailbox declares whether membership is exclusive
 * (`folder`), non-exclusive (`label`) or computed (`view`). This covers Gmail
 * labels as well as Exchange and IMAP folders without provider-specific
 * branches in the UI.
 *
 * All values are plain, JSON-serializable data so the cache layer can persist
 * them unchanged.
 */
import type {
  AccountId,
  AttachmentId,
  Cursor,
  MailboxId,
  MessageId,
  ThreadId,
} from "./ids";

/** Every provider implementation the app knows about. */
export type ProviderType = "gmail" | "microsoft" | "imap" | "demo";

/** A connected mail account. Contains no credentials. */
export interface Account {
  readonly id: AccountId;
  readonly type: ProviderType;
  /** Primary address, also used as the login hint for re-authentication. */
  readonly email: string;
}

/**
 * How messages relate to a mailbox:
 * - `folder`: exclusive. A message is in exactly one folder (Exchange, IMAP).
 * - `label`: non-exclusive. A message can carry any number of labels (Gmail).
 * - `view`: virtual and query-backed (Gmail "All Mail", "Starred"). Never a
 *   drop target.
 */
export type MailboxKind = "folder" | "label" | "view";

/**
 * Special purpose of a mailbox. Same vocabulary as JMAP and IMAP SPECIAL-USE
 * (RFC 6154), so every provider can map onto it.
 */
export type MailboxRole =
  | "inbox"
  | "flagged"
  | "important"
  | "sent"
  | "drafts"
  | "scheduled"
  | "snoozed"
  | "all"
  | "archive"
  | "junk"
  | "trash";

/** Display order of mailboxes with a role, used for sorting siblings in the tree. */
export const MAILBOX_ROLE_ORDER: readonly MailboxRole[] = [
  "inbox",
  "flagged",
  "important",
  "sent",
  "drafts",
  "scheduled",
  "snoozed",
  "all",
  "archive",
  "junk",
  "trash",
];

/**
 * Well-known mailboxes without a role (Gmail's inbox categories), so the
 * interface can name them in its language. `backFromSnooze` is a hidden
 * view: the Inbox's mail that came back from snooze (pinned atop it).
 * `focused` and `other` are hidden views of the Inbox (its `parentId`):
 * Outlook's Focused Inbox, by each message's {@link MessageSummary.focus}.
 */
export type StandardMailbox =
  | "categories"
  | "primary"
  | "social"
  | "promotions"
  | "updates"
  | "forums"
  | "backFromSnooze"
  | "focused"
  | "other";

/** Which side of a split Inbox a message is on (Outlook's Focused Inbox). */
export type Focus = "focused" | "other";

/** A sender whose mail always goes to one side of the split Inbox. */
export interface FocusRule {
  /** The sender's address (rules are per address). */
  readonly address: string;
  readonly name?: string;
  readonly focus: Focus;
}

/** Message counters of a mailbox. */
export interface MailboxCounts {
  readonly unread: number;
  readonly total: number;
}

/** Colours of a label chip. CSS colours, e.g. `#16a766`. */
export interface MailboxColor {
  readonly background: string;
  readonly text: string;
}

/** A label, folder or view, as shown in the mailbox tree. */
export interface Mailbox {
  readonly id: MailboxId;
  /** Leaf display name, e.g. "Clients" for the Gmail label "Work/Clients". */
  readonly name: string;
  readonly parentId?: MailboxId;
  readonly kind: MailboxKind;
  readonly role?: MailboxRole;
  /** A well-known mailbox without a role; its name is the provider's (English). */
  readonly standard?: StandardMailbox;
  /**
   * `false` for grouping nodes that hold no messages themselves, e.g. IMAP
   * `\Noselect` folders or the Gmail "Categories" group.
   */
  readonly selectable: boolean;
  /** The user asked the provider to hide this mailbox from the folder list. */
  readonly hidden: boolean;
  /**
   * Users may put messages here or take them out: a target for moving and
   * labelling. False for computed views and system mailboxes like Sent.
   */
  readonly assignable: boolean;
  readonly counts?: MailboxCounts;
  readonly color?: MailboxColor;
}

/** A parsed address from an address header. */
export interface EmailAddress {
  readonly name?: string;
  readonly address: string;
}

/**
 * Per-message state that is *not* modelled as mailbox membership, even where
 * the provider stores it that way (Gmail's `UNREAD` and `STARRED` labels).
 */
export interface MessageFlags {
  readonly seen: boolean;
  readonly flagged: boolean;
}

/** What the message list needs to render one row. */
export interface MessageSummary {
  readonly id: MessageId;
  readonly threadId?: ThreadId;
  /**
   * Mailboxes the message is a member of. Contains one entry for folder-based
   * providers and any number for label-based ones. Never contains flag-like
   * labels such as `UNREAD` or `STARRED`.
   */
  readonly mailboxIds: readonly MailboxId[];
  readonly from?: EmailAddress;
  readonly to: readonly EmailAddress[];
  readonly subject: string;
  /** Short plain-text preview of the body. */
  readonly snippet: string;
  /** When the provider received the message, as an ISO 8601 string. */
  readonly receivedAt: string;
  readonly flags: MessageFlags;
  /** May be a heuristic in list views (Gmail's metadata format has no MIME parts). */
  readonly hasAttachments: boolean;
  /** A scheduled mail: when it goes out, as an ISO 8601 string. */
  readonly sendAt?: string;
  /**
   * A scheduled mail that waits in the drafts mailbox: the action0 (browser
   * or app) that scheduled it, which sends it; others wait a moment. Opaque.
   */
  readonly scheduledBy?: string;
  /** A snoozed message: when it comes back into the Inbox, as an ISO 8601 string. */
  readonly snoozedUntil?: string;
  /** It came back from snooze and hasn't been opened since (pinned atop the Inbox). */
  readonly backFromSnooze?: true;
  /**
   * Its side of the split Inbox, from providers with Focused Inbox
   * (`ProviderCapabilities.focusedInbox`); absent: focused.
   */
  readonly focus?: Focus;
}

/** Metadata of an attachment or inline part. */
export interface AttachmentInfo {
  readonly id: AttachmentId;
  readonly filename: string;
  readonly mimeType: string;
  /** Size in bytes. */
  readonly size: number;
  /**
   * The part's `Content-ID`. Many mail programs give one to every file:
   * whether the text shows it as a picture says `core/attachments.ts`.
   */
  readonly contentId?: string;
}

/**
 * How to leave a mailing list, from the `List-Unsubscribe` and
 * `List-Unsubscribe-Post` headers (RFC 2369, RFC 8058). Senders may offer
 * several ways; at least one is set.
 */
export interface Unsubscribe {
  /** An https URL that takes the RFC 8058 one-click POST. */
  readonly oneClick?: string;
  /** A mail to send, from a `mailto:` URL. */
  readonly mail?: {
    readonly to: string;
    readonly subject?: string;
    readonly body?: string;
  };
  /** A web page where the user unsubscribes (http or https). */
  readonly page?: string;
}

/**
 * A calendar invitation in a mail: which event (iCalendar UID) and what the
 * mail does with it (`METHOD`: a request, a cancellation, or an answer).
 */
export interface Invitation {
  readonly uid: string;
  readonly method: "request" | "cancel" | "reply";
  /**
   * The iCalendar part itself, for providers that answer from it (CalDAV
   * accounts: an invitation that isn't in a calendar yet). Kept in memory
   * only, like the rest of the message.
   */
  readonly ics?: string;
}

/** Body of a message. Both parts are raw and **unsanitized**. */
export interface MessageBody {
  readonly html?: string;
  readonly text?: string;
}

/** A complete message, as shown in the reader. */
export interface Message extends MessageSummary {
  readonly cc: readonly EmailAddress[];
  readonly bcc: readonly EmailAddress[];
  readonly replyTo: readonly EmailAddress[];
  /** The `Message-ID` header (with angle brackets), for replies. */
  readonly internetMessageId?: string;
  /** Message-IDs from the `References` header, oldest first. */
  readonly references: readonly string[];
  /** Set for mailing lists that say how to unsubscribe. */
  readonly unsubscribe?: Unsubscribe;
  /** Set for calendar invitations (an iCalendar part in the mail). */
  readonly invitation?: Invitation;
  readonly body: MessageBody;
  readonly attachments: readonly AttachmentInfo[];
}

/**
 * A conversation as a list row: all its messages (in every mailbox, Trash
 * and Spam included), oldest first.
 */
export interface ThreadSummary {
  readonly id: ThreadId;
  readonly messages: readonly MessageSummary[];
}

/** A complete conversation, as the reader shows it: messages oldest first. */
export interface Thread {
  readonly id: ThreadId;
  readonly messages: readonly Message[];
}

/** An address the account can send from (Gmail: its send-as addresses). */
export interface Sender {
  readonly address: string;
  /** Display name for the From header. */
  readonly name?: string;
  /** Used for new mail. */
  readonly isDefault: boolean;
  /** HTML signature as stored with the provider (unsanitized); "" for none. */
  readonly signature: string;
  /** Replies to mail from this address go here (the `Reply-To` header). */
  readonly replyTo?: EmailAddress;
  /** Mail from this address also goes to it as Bcc (a copy for yourself). */
  readonly bccSelf?: boolean;
  /**
   * `false`: an address that isn't one of the account's set-up addresses,
   * offered for a reply because the mail went to it (a `+tag` of one of
   * yours, or an address at a catch-all domain).
   */
  readonly setUp?: false;
}

/** One page of a paginated result. */
export interface Page<T> {
  readonly items: readonly T[];
  /** Pass this back to get the next page. Absent on the last page. */
  readonly nextCursor?: Cursor;
  /**
   * On the last page of a list over several folders that ends early: how
   * many messages of each folder it covers (the newest ones, or the oldest
   * in an oldest-first list).
   */
  readonly perFolder?: number;
}
