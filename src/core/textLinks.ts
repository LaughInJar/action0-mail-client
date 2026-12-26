/** Finds web and mail addresses in plain text, so they can be links. */

/** A piece of text; with `href`, a link that shows the address itself. */
export interface TextPart {
  readonly text: string;
  readonly href?: string;
}

/**
 * Web addresses up to a space, quote or angle bracket, and mail addresses.
 * Both start only where a word does (which also keeps long words cheap).
 */
const ADDRESS =
  /(?<![\p{L}\p{N}._%+@/-])(?:(?:https?:\/\/|www\.)[^\s<>"“”«»]+|(?:mailto:)?[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/giu;

const BRACKETS: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

/**
 * `text` in pieces, with the addresses in it as links (http, https and
 * mailto only). Punctuation after an address isn't part of it, nor is a
 * bracket that was opened before it.
 */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const address = trimEnd(match[0]);
    const href = hrefOf(address);
    if (href === undefined) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: address, href });
    end = match.index + address.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

/** Without the sentence's punctuation at the end. */
function trimEnd(address: string): string {
  const count = new Map<string, number>();
  for (const char of address) count.set(char, (count.get(char) ?? 0) + 1);
  let end = address.length;
  for (; end > 0; end--) {
    const last = address[end - 1] ?? "";
    const opening = BRACKETS[last];
    if (opening !== undefined) {
      const closed = count.get(last) ?? 0;
      if ((count.get(opening) ?? 0) >= closed) break;
      count.set(last, closed - 1);
    } else if (!/[.,;:!?'’*_~…]/.test(last)) break;
  }
  return address.slice(0, end);
}

function hrefOf(address: string): string | undefined {
  const web = /^https?:/i.test(address)
    ? address
    : /^www\./i.test(address)
      ? `https://${address}`
      : undefined;
  if (web === undefined)
    return `mailto:${encodeURI(address.replace(/^mailto:/i, ""))}`;
  try {
    const { hostname, href } = new URL(web);
    // "www.example" alone is no address, "http://localhost" is.
    return address === web || hostname.split(".").length > 2 ? href : undefined;
  } catch {
    return undefined;
  }
}
