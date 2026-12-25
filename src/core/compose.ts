/**
 * Outgoing mail: what a draft contains, and the provider-agnostic rules for
 * replies and forwards (recipients, subjects, threading headers).
 */
import type { AttachmentId, DraftId, MessageId, ThreadId } from "./ids";
import type { AttachmentInfo, EmailAddress, Message, Sender } from "./model";
import type { Schedule } from "./schedule";

/** Where the bytes of an attachment are: a part of another message. */
export interface PartSource {
  readonly messageId: MessageId;
  readonly attachmentId: AttachmentId;
}

/**
 * A file of an outgoing mail: one of your own, or a part of another message
 * (forwards, reopened drafts). One of `source` and `content` is always set.
 */
export interface OutgoingAttachment {
  /** Identifies the attachment while composing. */
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  /** Size in bytes. */
  readonly size: number;
  /** Set for inline images, which the HTML references as `cid:<contentId>`. */
  readonly contentId?: string;
  /** Where to fetch the bytes from while they aren't loaded. */
  readonly source?: PartSource;
  /**
   * The bytes: a File for your own files; for parts of other messages, once
   * loaded (kept in memory while composing, so saves don't download them
   * again).
   */
  readonly content?: Blob;
}

/** A part of another message as an outgoing attachment (forwards, reopened drafts). */
export function attachmentOf(
  messageId: MessageId,
  part: AttachmentInfo,
): OutgoingAttachment {
  return {
    id: `${messageId}/${part.id}`,
    filename: part.filename,
    mimeType: part.mimeType,
    size: part.size,
    ...(part.contentId === undefined ? {} : { contentId: part.contentId }),
    source: { messageId, attachmentId: part.id },
  };
}

/** Whether `html` shows the part with this content ID (`cid:<contentId>`, maybe percent-encoded). */
export function showsPart(html: string, contentId: string): boolean {
  return (
    html.includes(`cid:${contentId}`) ||
    html.includes(`cid:${encodeURIComponent(contentId)}`)
  );
}

/**
 * A message's parts as the attachments of a draft made from it. Many mail
 * programs (Gmail too) give every file a `Content-ID`; only those the HTML
 * shows are inline, all others are files.
 */
export function draftAttachments(
  message: Pick<Message, "id" | "body" | "attachments">,
): OutgoingAttachment[] {
  const html = message.body.html ?? "";
  return message.attachments.map((part) => {
    const { contentId, ...file } = attachmentOf(message.id, part);
    return contentId !== undefined && showsPart(html, contentId)
      ? { ...file, contentId }
      : file;
  });
}

/** Bytes that the attachments add to a mail (inline images included). */
export function attachmentBytes(
  attachments: readonly OutgoingAttachment[],
): number {
  return attachments.reduce((sum, attachment) => sum + attachment.size, 0);
}

/** What keeps a reply or forward in its conversation. */
export interface Threading {
  /** The provider's conversation (Gmail `threadId`). */
  readonly threadId?: ThreadId;
  /** `Message-ID` of the message replied to. */
  readonly inReplyTo?: string;
  /** `References` header: the conversation's Message-IDs, oldest first. */
  readonly references: readonly string[];
  /**
   * The draft forwards the message `inReplyTo` names, rather than answering
   * it (Outlook then records it as forwarded).
   */
  readonly forward?: true;
}

/** The content of a draft, as the composer edits it. */
export interface DraftInput {
  /** The draft to replace; absent for a new draft. */
  readonly id?: DraftId;
  readonly to: readonly EmailAddress[];
  readonly cc: readonly EmailAddress[];
  readonly bcc: readonly EmailAddress[];
  readonly subject: string;
  /** The whole HTML body: what the user wrote plus any quote. */
  readonly html: string;
  /** Plain-text version of {@link html}. */
  readonly text: string;
  /** Files and inline images. */
  readonly attachments: readonly OutgoingAttachment[];
  readonly threading?: Threading;
  /** One of the account's {@link Sender} addresses; the provider's default if absent. */
  readonly from?: EmailAddress;
  /** Where replies should go (the `Reply-To` header), if not to From. */
  readonly replyTo?: readonly EmailAddress[];
  /**
   * A scheduled draft's time: providers whose drafts wait for the app
   * (`scheduling: "drafts"`) keep it with every save; sending ignores it.
   */
  readonly schedule?: Schedule;
}

/** A mail that went out. */
export interface SentDraft {
  readonly messageId: MessageId;
  /**
   * Set when the mail went out but storing its copy in the sent mailbox
   * failed (IMAP): why. The draft is still there then.
   */
  readonly copyFailed?: unknown;
}

/** A saved draft. */
export interface Draft extends DraftInput {
  readonly id: DraftId;
  /** Id of the draft's current message (changes with every save in Gmail). */
  readonly messageId: MessageId;
}

/** How a composer was started. */
export type ReplyMode = "reply" | "reply-all";

const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

/** Removes duplicates (case-insensitive), keeping the first occurrence. */
export function uniqueAddresses(
  addresses: readonly EmailAddress[],
  except: readonly EmailAddress[] = [],
): EmailAddress[] {
  const seen = new Set(except.map((a) => a.address.toLowerCase()));
  return addresses.filter((a) => {
    const key = a.address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Who a reply goes to. Like Gmail:
 * - reply: the Reply-To addresses, or else the sender;
 * - reply all: also everyone else in To (to "To") and Cc (to "Cc");
 * - replying to your own message goes to its original recipients.
 * Your own addresses (`me`) are left out, unless nobody else is left.
 */
export function replyRecipients(
  original: Message,
  mode: ReplyMode,
  me: readonly string[],
): { to: EmailAddress[]; cc: EmailAddress[] } {
  const isMine = (address: EmailAddress) =>
    me.some((mine) => sameAddress(mine, address.address));
  const notMine = (list: readonly EmailAddress[]) =>
    list.filter((address) => !isMine(address));
  const sender = original.replyTo.length
    ? original.replyTo
    : original.from
      ? [original.from]
      : [];
  const fromMe = original.from !== undefined && isMine(original.from);

  let to: EmailAddress[];
  if (fromMe) {
    to = notMine(original.to);
    if (to.length === 0) to = [...original.to];
  } else {
    to = [...sender, ...(mode === "reply-all" ? notMine(original.to) : [])];
  }
  to = uniqueAddresses(to);
  const cc =
    mode === "reply-all" ? uniqueAddresses(notMine(original.cc), to) : [];
  return { to, cc };
}

/**
 * The address to answer `original` from: the one of yours it was sent to
 * (To, then Cc), or else your default. Undefined without senders.
 *
 * With `unlisted` (accounts whose addresses the user manages in action0),
 * an address that isn't set up counts too: a `+tag` of one of yours, or
 * any address at a `catchAll` domain. It comes back with `setUp: false`,
 * your default's name, and the signature of the address it tags (else
 * your default's).
 */
export function replyFrom(
  original: Message,
  senders: readonly Sender[],
  unlisted?: { readonly catchAll: readonly string[] },
): Sender | undefined {
  const recipients = [...original.to, ...original.cc];
  for (const recipient of recipients) {
    const mine = senders.find((sender) =>
      sameAddress(sender.address, recipient.address),
    );
    if (mine) return mine;
  }
  const fallback = defaultSender(senders);
  if (!unlisted) return fallback;
  // Not set up, but yours: a +tag of one of your addresses, or any address
  // at a domain marked as catch-all.
  const domains = new Set(
    unlisted.catchAll.map((domain) => domain.toLowerCase()),
  );
  for (const { address } of recipients) {
    const tagged = senders.find((sender) =>
      sameAddress(withoutTag(address), sender.address),
    );
    const domain = address.split("@").at(-1)?.toLowerCase() ?? "";
    if (tagged !== undefined || domains.has(domain))
      return {
        address,
        ...(fallback?.name ? { name: fallback.name } : {}),
        isDefault: false,
        signature: (tagged ?? fallback)?.signature ?? "",
        setUp: false,
      };
  }
  return fallback;
}

/** An address without its `+tag` (`me+shop@x` → `me@x`). */
function withoutTag(address: string): string {
  return address.replace(/\+[^@]*@/, "@");
}

/** The sender for new mail. */
export function defaultSender(senders: readonly Sender[]): Sender | undefined {
  return senders.find((sender) => sender.isDefault) ?? senders[0];
}

/** A sender as the From address. */
export function fromAddress(sender: Sender): EmailAddress {
  return {
    address: sender.address,
    ...(sender.name ? { name: sender.name } : {}),
  };
}

const REPLY_PREFIX = /^\s*(re|aw|sv|antw|vs)(\[\d+\])?\s*:/i;
const FORWARD_PREFIX = /^\s*(fwd?|wg|tr|vb|rv)\s*:/i;

/** "Re: …", unless the subject already is a reply. */
export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return REPLY_PREFIX.test(trimmed) ? trimmed : `Re: ${trimmed}`.trim();
}

/** "Fwd: …", unless the subject already is a forward. */
export function forwardSubject(subject: string): string {
  const trimmed = subject.trim();
  return FORWARD_PREFIX.test(trimmed) ? trimmed : `Fwd: ${trimmed}`.trim();
}

/** Headers that file a reply or forward of `original` into its conversation. */
export function threadingFor(original: Message): Threading {
  const own = original.internetMessageId;
  return {
    ...(original.threadId === undefined ? {} : { threadId: original.threadId }),
    ...(own === undefined ? {} : { inReplyTo: own }),
    references: [
      ...new Set([...original.references, ...(own === undefined ? [] : [own])]),
    ],
  };
}
