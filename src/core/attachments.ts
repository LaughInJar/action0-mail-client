/**
 * Telling a mail's files from the pictures in its text. Many mail programs
 * (Gmail and Apple Mail too) give every part a `Content-ID`, so having one
 * says nothing: only what the HTML shows (`cid:`) is part of the text.
 */
import type { AttachmentInfo, Message } from "./model";

/** The addresses of parts shown in HTML, up to where an attribute or `url()` ends. */
const CID = /\bcid:([^"'\s<>)]+)/gi;

/**
 * The content IDs of the parts that `html` shows, as they're written and
 * decoded (`cid:image%40host` shows the part `<image@host>`).
 */
export function shownContentIds(html: string): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [, written = ""] of html.matchAll(CID)) {
    const id = written.replace(/&amp;/gi, "&");
    ids.add(id);
    ids.add(decoded(id));
  }
  return ids;
}

/** Whether `html` shows the part with this content ID. */
export function showsPart(html: string, contentId: string): boolean {
  const ids = shownContentIds(html);
  return (
    ids.has(contentId) ||
    ids.has(decoded(contentId)) ||
    // Characters an address can't have, written as they are all the same.
    (/["'\s<>)]/.test(contentId) && html.includes(`cid:${contentId}`))
  );
}

/** The pictures that the mail's text shows. */
export function inlineImages({
  body: { html },
  attachments,
}: Pick<Message, "body" | "attachments">): readonly AttachmentInfo[] {
  if (html === undefined) return [];
  return attachments.filter(
    ({ contentId, mimeType }) =>
      contentId !== undefined &&
      mimeType.toLowerCase().startsWith("image/") &&
      showsPart(html, contentId),
  );
}

/** What's attached to the mail: everything that isn't a picture in its text. */
export function fileAttachments(
  message: Pick<Message, "body" | "attachments">,
): readonly AttachmentInfo[] {
  const inline = new Set(inlineImages(message));
  return message.attachments.filter((attachment) => !inline.has(attachment));
}

function decoded(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
