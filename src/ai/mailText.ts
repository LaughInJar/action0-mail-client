/**
 * Mail as the AI reads it: plain text with the headers that matter (times
 * in the user's time zone), never attachments, images or text the sender
 * hid. Conversations leave out the earlier mail a reply quotes when that
 * mail is one of the conversation's own; anything else quoted (a forwarded
 * mail) stays. Long ones keep only the newest messages that fit.
 */
import { formatAddress } from "../core/addresses";
import type { EmailAddress, Message } from "../core/model";
import { htmlToText } from "../compose/html";
import { sanitizeMailHtml } from "../security/sanitize";

/** The mail as text, and how many of its messages it holds. */
export interface MailText {
  readonly text: string;
  readonly included: number;
  readonly total: number;
}

/** How many characters of mail the AI reads at most. */
export const MAIL_BUDGET = {
  /** Online services read a lot at once. */
  online: 100_000,
  /** Local models often read only a few thousand words. */
  local: 12_000,
} as const;

/** Inline styles that hide an element (preheaders, invisible text). */
const HIDDEN_STYLE =
  /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(\.0+)?\s*(;|$)|font-size\s*:\s*0(px|pt|em|rem|%)?\s*(;|$)|max-height\s*:\s*0(px)?\s*(;|$)|mso-hide\s*:\s*all/i;

/** Where earlier mail is quoted as one element (Gmail, Apple Mail, Thunderbird). */
const QUOTES = '.gmail_quote, .gmail_extra, blockquote[type="cite"]';

/** Where Outlook's quoted mail starts: it's everything that follows. */
const OUTLOOK_QUOTES = "#appendonsend, #divRplyFwdMsg";

/** The line above a quote ("On …, … wrote:"), when it isn't part of it. */
const ATTRIBUTION = ".moz-cite-prefix, .gmail_attr";

/**
 * The messages (oldest first) as text: the newest ones that fit into
 * `budget` characters, oldest first again. The newest is always included,
 * shortened if it alone is too long.
 */
export function mailText(
  messages: readonly Message[],
  budget: number,
): MailText {
  const thread = messages.length > 1;
  const blocks: string[] = [];
  let used = 0;
  const known = thread ? knownMails(messages) : undefined;
  for (const message of [...messages].reverse()) {
    const block = messageBlock(message, known?.(message.id));
    if (blocks.length > 0 && used + block.length > budget) break;
    blocks.unshift(
      block.length > budget ? `${block.slice(0, budget)}\n[…]` : block,
    );
    used += block.length;
  }
  const total = messages.length;
  const text = thread
    ? blocks
        .map(
          (block, index) =>
            `--- Message ${String(total - blocks.length + index + 1)} of ${String(total)} ---\n${block}`,
        )
        .join("\n\n")
    : (blocks[0] ?? "");
  return { text, included: blocks.length, total };
}

/**
 * A time as the user's clock shows it, with the weekday and the offset
 * ("Fri 2026-10-16 20:59 (UTC+02:00)"), so the AI can work out "Friday"
 * and "tomorrow" the way the user means them.
 */
export function localTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const weekday = date.toLocaleDateString("en-US", { weekday: "short" });
  return `${weekday} ${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} (UTC${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)})`;
}

/**
 * Whether a quoted mail needn't be read again: `quoted` is its text,
 * `header` what the mail program put above it.
 */
type IsKnown = (quoted: string, header: string) => boolean;

/** Text for comparing: only its letters and digits, however it was wrapped. */
const compact = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");

/** How much of a mail's own text finds it in a quote. */
const START = { min: 12, max: 120 } as const;

/** How long a quote's header may be when it can't be told from the text. */
const MAX_HEADER = 120;

/**
 * Finds the conversation's own mails in quotes: the quote has to start
 * with the mail. A forwarded mail that quotes the conversation further
 * down is therefore kept. So is a mail of a few words only ("OK, thanks"),
 * which could be in any other; reading that twice does no harm.
 */
function knownMails(messages: readonly Message[]) {
  const known = messages.map((message) => {
    const own = compact(bodyText(message, () => true));
    return { id: message.id, start: own.slice(0, START.max) };
  });
  return (id: Message["id"]): IsKnown =>
    (quoted, header) => {
      const text = compact(quoted);
      const before = header ? compact(header).length : MAX_HEADER;
      return known.some((mail) => {
        if (mail.id === id || mail.start.length < START.min) return false;
        const at = text.indexOf(mail.start);
        return at >= 0 && at <= before;
      });
    };
}

function messageBlock(message: Message, isKnown?: IsKnown): string {
  const header = [
    message.from && `From: ${formatAddress(message.from)}`,
    addresses("To", message.to),
    addresses("Cc", message.cc),
    `Date: ${localTime(new Date(message.receivedAt))}`,
    `Subject: ${message.subject}`,
  ].filter(Boolean);
  return `${header.join("\n")}\n\n${bodyText(message, isKnown)}`;
}

function addresses(
  name: string,
  list: readonly EmailAddress[],
): string | undefined {
  return list.length > 0
    ? `${name}: ${list.map(formatAddress).join(", ")}`
    : undefined;
}

/**
 * The text the reader shows: the HTML (sanitized, without hidden elements)
 * if there is any, else the text part. Text parts are often a stub ("view
 * this mail in your browser") next to the real HTML. Without the quotes
 * that are `isKnown`.
 */
export function bodyText(message: Message, isKnown?: IsKnown): string {
  const { html, text } = message.body;
  const shown = html === undefined ? "" : visibleText(html, isKnown);
  if (shown.trim() !== "" || text === undefined) return shown;
  return isKnown ? withoutQuotedLines(text, isKnown) : text.trim();
}

/**
 * Mail HTML as the text a reader sees: sanitized, without hidden elements
 * (and without the quoted mail that is `isKnown`).
 */
export function visibleText(html: string, isKnown?: IsKnown): string {
  const doc = new DOMParser().parseFromString(
    sanitizeMailHtml(html).html,
    "text/html",
  );
  for (const element of Array.from(doc.body.querySelectorAll("*")))
    if (
      element.isConnected &&
      (element.hasAttribute("hidden") ||
        HIDDEN_STYLE.test(element.getAttribute("style") ?? ""))
    )
      element.remove();
  if (isKnown) dropQuotes(doc.body, isKnown);
  return htmlToText(doc.body.innerHTML);
}

/** Takes out the quoted mails that are `isKnown`, with the line above them. */
function dropQuotes(body: HTMLElement, isKnown: IsKnown): void {
  // As `bodyText` gives the mails to compare with (links with addresses).
  const textOf = (elements: readonly (Element | null | undefined)[]) =>
    elements.map((element) => htmlToText(element?.outerHTML ?? "")).join(" ");
  for (const quote of Array.from(body.querySelectorAll(QUOTES))) {
    // Inside another quote: gone with it, or part of what it says.
    if (quote.parentElement?.closest(QUOTES)) continue;
    const above = quote.previousElementSibling;
    const outside = above?.matches(ATTRIBUTION) ? above : null;
    const header = textOf([quote.querySelector(ATTRIBUTION)]);
    if (!isKnown(textOf([quote]), header)) continue;
    outside?.remove();
    quote.remove();
  }
  const marker = body.querySelector(OUTLOOK_QUOTES);
  if (!marker) return;
  const quoted = [marker];
  for (
    let next = marker.nextElementSibling;
    next;
    next = next.nextElementSibling
  )
    quoted.push(next);
  const header = textOf([
    quoted.find((element) => element.id === "divRplyFwdMsg"),
  ]);
  if (isKnown(textOf(quoted), header))
    for (const element of quoted) element.remove();
}

/**
 * Plain text without the `>` lines that are `isKnown`, and the
 * "On …, … wrote:" line above them.
 */
function withoutQuotedLines(text: string, isKnown: IsKnown): string {
  const kept: string[] = [];
  let quoted: string[] = [];
  const endQuote = () => {
    if (quoted.length === 0) return;
    const inside = quoted.map((line) => line.replace(/^>\s?/, "")).join("\n");
    if (isKnown(inside, "")) {
      // The attribution line ends with a colon right before the quote.
      const above = kept.findLastIndex((line) => line.trim() !== "");
      if (kept[above]?.trimEnd().endsWith(":")) kept.splice(above, 1);
    } else kept.push(...quoted);
    quoted = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.startsWith(">")) quoted.push(line);
    else {
      endQuote();
      kept.push(line);
    }
  }
  endQuote();
  return kept.join("\n").trim();
}
