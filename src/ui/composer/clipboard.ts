/** What a paste brings: text, or files. */

/**
 * The files of a paste, or none if it's really text. Excel, Word and
 * Numbers put a picture of what was copied next to it; the text is what's
 * wanted then. Copied pictures and files come without any text in their
 * HTML (their name or address is only there as plain text).
 */
export function pastedFiles(data: DataTransfer | null): File[] {
  const files = Array.from(data?.files ?? []);
  if (files.length === 0 || hasText(data?.getData("text/html") ?? ""))
    return [];
  return files;
}

function hasText(html: string): boolean {
  if (html === "") return false;
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const hidden of body.querySelectorAll("style, script, title"))
    hidden.remove();
  return body.textContent.trim() !== "";
}
