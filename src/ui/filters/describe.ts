import type {
  AutoReply,
  FilterCapabilities,
  MailFilter,
} from "../../core/filters";
import type { MailboxId } from "../../core/ids";
import type { Mailbox } from "../../core/model";
import type { I18n } from "../../i18n/context";
import { formatBytes } from "../common/format";

/** A filter in one line: what it looks for, and what it does. */
export interface FilterSummary {
  readonly conditions: string;
  readonly actions: string;
}

/**
 * The summary of a filter in the account's words (labels or categories),
 * e.g. "From news@shop.at" and "skip the Inbox, label Shopping".
 */
export function describeFilter(
  filter: MailFilter,
  capabilities: FilterCapabilities,
  mailboxes: readonly Mailbox[],
  t: I18n,
): FilterSummary {
  const f = t.filters;
  const { conditions: c, actions: a } = filter;
  const quoted = (values: readonly string[]) =>
    values.map((value) => `“${value}”`).join(f.or);
  const plain = (values: readonly string[]) => values.join(f.or);
  const nameOf = (id: MailboxId) =>
    mailboxes.find((mailbox) => mailbox.id === id)?.name ?? id;
  const categories = !capabilities.actions.includes("skipInbox");
  const conditions = [
    ...(c.from.length > 0 ? [f.summaryFrom(plain(c.from))] : []),
    ...(c.to.length > 0 ? [f.summaryTo(plain(c.to))] : []),
    ...(c.subject.length > 0 ? [f.summarySubject(quoted(c.subject))] : []),
    ...(c.words.length > 0 ? [f.summaryWords(quoted(c.words))] : []),
    ...(c.notWords.length > 0 ? [f.summaryNotWords(quoted(c.notWords))] : []),
    ...(c.hasAttachment ? [f.summaryAttachment] : []),
    ...(c.size
      ? [
          (c.size.compare === "larger" ? f.summaryLarger : f.summarySmaller)(
            formatBytes(c.size.bytes, t.locale),
          ),
        ]
      : []),
  ];
  const actions = [
    ...(a.skipInbox ? [f.summarySkipInbox] : []),
    ...(a.moveTo === undefined ? [] : [f.summaryMoveTo(nameOf(a.moveTo))]),
    ...a.labels.map((id) =>
      (categories ? f.summaryCategory : f.summaryLabel)(nameOf(id)),
    ),
    ...(a.markRead ? [f.summaryMarkRead] : []),
    ...(a.star ? [f.summaryStar] : []),
    ...(a.forwardTo.length > 0
      ? [f.summaryForward(a.forwardTo.join(", "))]
      : []),
    ...(a.trash ? [f.summaryTrash] : []),
    ...(a.neverSpam ? [f.summaryNeverSpam] : []),
    ...(a.stop ? [f.summaryStop] : []),
    ...(filter.more ? [f.andMore] : []),
  ];
  return {
    conditions: conditions.join(" · "),
    actions: actions.join(", "),
  };
}

/**
 * The index of the quote that closes the one at `start`, or -1 (then it's
 * a plain character, as in `5" display`). `""` is a quote inside quotes.
 */
function closingQuote(text: string, start: number, doubled: boolean): number {
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] !== '"') continue;
    if (!doubled || text[index + 1] !== '"') return index;
    index += 1;
  }
  return -1;
}

/**
 * A value in the quotes phones and Macs type by themselves („…“, “…”,
 * «…»), up to the next comma or the end, if it needs them: with a comma.
 */
const TYPED_QUOTES = /^[„“”«»]([^„“”«»]*,[^„“”«»]*)[“”«»]\s*(?=,|$)/;

/** `text` at the commas outside quotes. */
function splitAtCommas(text: string, doubled: boolean): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const typed =
      text.slice(start, index).trim() === ""
        ? TYPED_QUOTES.exec(text.slice(index))
        : null;
    if (typed) {
      index += typed[0].length - 1;
    } else if (text[index] === '"') {
      const end = closingQuote(text, index, doubled);
      if (end !== -1) index = end;
    } else if (text[index] === ",") {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Splits what was typed into a field: commas separate values, except in
 * quotes. The quotes stay where they mean something to the provider
 * (`phrases`: Gmail's exact phrase); elsewhere they're taken off a value
 * that is all in quotes.
 */
export function valuesOf(text: string, phrases = false): string[] {
  return splitAtCommas(text, !phrases)
    .map((part) => {
      const value = part.trim();
      const typed = TYPED_QUOTES.exec(value)?.[1];
      if (typed !== undefined) return phrases ? `"${typed}"` : typed.trim();
      return !phrases &&
        value.length > 1 &&
        value.startsWith('"') &&
        closingQuote(value, 0, true) === value.length - 1
        ? value.slice(1, -1).replace(/""/g, '"').trim()
        : value;
    })
    .filter((value) => value !== "");
}

/**
 * A field's text for its values, which {@link valuesOf} reads back: a
 * value with a comma of its own goes in quotes, and so does one with a
 * stray quote, which would pair up with the next value's.
 */
export function textOf(values: readonly string[], phrases = false): string {
  return values
    .map((value) => {
      const stray = value.split('"').length % 2 === 0;
      if (phrases)
        return stray || splitAtCommas(value, false).length > 1
          ? `"${value.replace(/"/g, "")}"`
          : value;
      return stray || value.includes(",") || value.startsWith('"')
        ? `"${value.replace(/"/g, '""')}"`
        : value;
    })
    .join(", ");
}

/** "Off", "On", "On from … to …" for an automatic reply. */
export function autoReplyStatus(reply: AutoReply, t: I18n): string {
  const f = t.filters;
  if (!reply.enabled) return f.autoReplyOff;
  const day = (value: string) => {
    const [year = 0, month = 1, date = 1] = value.split("-").map(Number);
    return new Intl.DateTimeFormat(t.locale, { dateStyle: "medium" }).format(
      new Date(year, month - 1, date),
    );
  };
  if (reply.start && reply.end)
    return f.autoReplyBetween(day(reply.start), day(reply.end));
  if (reply.start) return f.autoReplyFrom(day(reply.start));
  if (reply.end) return f.autoReplyUntil(day(reply.end));
  return f.autoReplyOn;
}
