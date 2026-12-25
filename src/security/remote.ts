/** What a mail may load when it's shown outside the reader's frame. */
export interface RemotePolicy {
  /** Pictures from other servers too, not just embedded ones. */
  readonly allowRemoteImages: boolean;
}

/**
 * Bases to read addresses with, as the page's own could be either:
 * `https:other.example` is another server only in a page that isn't https.
 */
const BASES = ["https://page.invalid/", "http://page.invalid/"] as const;

const parse = (value: string, base: string): URL | undefined => {
  try {
    return new URL(value, base);
  } catch {
    return undefined;
  }
};

/**
 * True if `value` is the address of something on another server, read as
 * browsers do (so ` /\t/evil.example` or `https:\\evil.example` count).
 */
export function isRemote(value: string): boolean {
  if (!/[:/\\]/.test(value)) return false;
  return BASES.some((base) => {
    const url = parse(value, base);
    return (
      url !== undefined &&
      /^(?:https?|ftp|wss?):$/.test(url.protocol) &&
      url.hostname !== "page.invalid"
    );
  });
}

/** True if `value` is an embedded picture (`data:`) or a part of the mail itself (`#id`). */
export function isEmbedded(value: string): boolean {
  return (
    value.trim().startsWith("#") || parse(value, BASES[0])?.protocol === "data:"
  );
}
