import type { EmailAddress } from "./model";

/** One entry of an address list as typed or pasted, valid or not. */
export interface AddressEntry {
  /** The entry as written (trimmed). */
  readonly raw: string;
  /** The parsed address, if the entry is a valid one. */
  readonly address?: EmailAddress;
}

/** Loose check for `local@domain.tld`, as mail clients do before sending. */
export function isValidAddress(address: string): boolean {
  return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(address);
}

/**
 * Parses an RFC 5322 address list such as
 * `"Doe, Jane" <jane@example.com>, bob@example.com, Team: a@x.org, b@x.org;`.
 *
 * Handles quoted display names (including commas and escapes), comments in
 * parentheses and groups. Invalid entries without an `@` are dropped.
 * `decodeName` decodes display names (e.g. RFC 2047 encoded words).
 */
export function parseAddressList(
  value: string | undefined,
  decodeName: (name: string) => string = (name) => name,
): EmailAddress[] {
  if (!value) return [];
  return splitTopLevel(value)
    .map((part) => parseMailbox(part, decodeName))
    .filter((address): address is EmailAddress => address !== undefined);
}

/**
 * Splits typed or pasted recipients into entries, keeping invalid ones so
 * they can be shown and fixed: `Anna <a@x.org>; nobody, b@y.com`.
 */
export function parseAddressInput(value: string): AddressEntry[] {
  return splitTopLevel(value.replace(/\r?\n/g, ","))
    .map((part) => part.trim())
    .filter(Boolean)
    .map((raw) => {
      const address = parseMailbox(raw, (name) => name);
      return address && isValidAddress(address.address)
        ? { raw, address }
        : { raw };
    });
}

/** `Name <address>` (quoted where needed), or just the address. */
export function formatAddress({ name, address }: EmailAddress): string {
  if (!name) return address;
  const quoted = /[",;:<>()@[\]\\]/.test(name)
    ? `"${name.replace(/(["\\])/g, "\\$1")}"`
    : name;
  return `${quoted} <${address}>`;
}

/** Splits at commas and group delimiters that are outside quotes, brackets and comments. */
function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;
  let commentDepth = 0;

  for (let i = 0; i < value.length; i++) {
    const char = value[i] ?? "";
    if (inQuotes) {
      current += char;
      if (char === "\\") {
        current += value[i + 1] ?? "";
        i++;
      } else if (char === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (char === '"') inQuotes = true;
    else if (char === "(") commentDepth++;
    else if (char === ")") commentDepth = Math.max(0, commentDepth - 1);
    else if (commentDepth === 0 && char === "<") angleDepth++;
    else if (commentDepth === 0 && char === ">")
      angleDepth = Math.max(0, angleDepth - 1);
    else if (commentDepth === 0 && angleDepth === 0) {
      if (char === ",") {
        parts.push(current);
        current = "";
        continue;
      }
      if (char === ":") {
        // Group display name: drop it.
        current = "";
        continue;
      }
      if (char === ";") {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** Where the parts of a mailbox are, as an RFC 5322 parser sees them. */
interface MailboxParts {
  /** The text without comments (`(…)`, nested ones too). */
  readonly text: string;
  /** What the first comment says. */
  readonly comment?: string;
  /** The last `<…>` of {@link text}: start, and the end after the `>`. */
  readonly angle?: { readonly start: number; readonly end: number };
}

/**
 * Finds the `<address>` of a mailbox: outside quotes and comments, and the
 * last one. A name can look like an address
 * (`"Boss <boss@company.com>" <someone@else.net>`), so taking any other
 * would show and answer somebody the mail isn't from.
 */
function mailboxParts(raw: string): MailboxParts {
  let text = "";
  let comment: string | undefined;
  let start: number | undefined;
  let angle: MailboxParts["angle"];

  for (let i = 0; i < raw.length; i++) {
    const char = raw[i] ?? "";
    // A quote or bracket that never closes is just a character.
    if (char === '"') {
      const end = closing(raw, i, char);
      text += raw.slice(i, end + 1);
      i = end;
      continue;
    }
    if (char === "(") {
      const end = closing(raw, i, ")");
      if (end > i) {
        comment ??= raw.slice(i + 1, end).replace(/\\(.)/g, "$1");
        i = end;
        continue;
      }
    }
    text += char;
    if (char === "<") start = text.length - 1;
    else if (char === ">" && start !== undefined) {
      angle = { start, end: text.length };
      start = undefined;
    }
  }
  return {
    text,
    ...(comment === undefined ? {} : { comment }),
    ...(angle ? { angle } : {}),
  };
}

/**
 * Where the quoted string or comment that starts at `start` ends (escapes
 * skipped, comments can be nested); `start` if it never does.
 */
function closing(text: string, start: number, end: '"' | ")"): number {
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (char === end) {
      if (--depth === 0) return i;
    } else if (char === "(" && end === ")") depth++;
  }
  return start;
}

function parseMailbox(
  raw: string,
  decodeName: (name: string) => string,
): EmailAddress | undefined {
  const { text, comment, angle } = mailboxParts(raw);
  const address = (
    angle ? text.slice(angle.start + 1, angle.end - 1) : text
  ).trim();
  if (!address.includes("@")) return undefined;
  const name = cleanName(
    angle
      ? text.slice(0, angle.start) + text.slice(angle.end)
      : (comment ?? ""),
    decodeName,
  );
  return name ? { name, address } : { address };
}

function cleanName(raw: string, decodeName: (name: string) => string): string {
  let name = raw.trim();
  if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) {
    name = name.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return decodeName(name).trim();
}
