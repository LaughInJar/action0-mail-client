/** Uploading files to a message or an event (Graph handles both the same way). */
import { isMailError, MailError } from "../../core/errors";
import { encodeBase64 } from "../../lib/base64url";
import type { GraphHttp } from "./http";
import { ATTACHMENT_SELECT } from "./mappers";
import type { GraphAttachment, GraphPage, GraphUploadSession } from "./types";

/** Files up to this size go up in one request; bigger ones use an upload session. */
export const SMALL_ATTACHMENT_BYTES = 3 * 1024 * 1024;

/** Upload session chunks: a multiple of 320 KiB, as Graph requires. */
export const UPLOAD_CHUNK_BYTES = 12 * 320 * 1024;

/** A file to upload. */
export interface UploadFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: Blob;
  /** The text shows it as a picture (`cid:`). */
  readonly contentId?: string;
}

/**
 * Uploads one file to `path` (`me/…/attachments`); resolves to its
 * attachment id when Graph says it.
 */
export async function uploadAttachment(
  http: GraphHttp,
  path: string,
  { filename, mimeType, content, contentId }: UploadFile,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const options = { retry: false, ...(signal ? { signal } : {}) };
  const inline = contentId === undefined ? {} : { contentId };
  if (content.size <= SMALL_ATTACHMENT_BYTES) {
    const created = await http.post<GraphAttachment>(
      path,
      {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: filename,
        contentType: mimeType,
        contentBytes: encodeBase64(new Uint8Array(await content.arrayBuffer())),
        isInline: contentId !== undefined,
        ...inline,
      },
      options,
    );
    return created.id;
  }
  const session = await http.post<GraphUploadSession>(
    `${path}/createUploadSession`,
    {
      AttachmentItem: {
        attachmentType: "file",
        name: filename,
        size: content.size,
        contentType: mimeType,
        isInline: contentId !== undefined,
        ...inline,
      },
    },
    options,
  );
  for (let start = 0; start < content.size; start += UPLOAD_CHUNK_BYTES) {
    try {
      await http.putChunk(
        session.uploadUrl,
        content.slice(start, start + UPLOAD_CHUNK_BYTES),
        { start, total: content.size },
        signal,
      );
    } catch (error) {
      if (!isMailError(error, "network")) throw error;
      // At the first chunk the browser may not be allowed to reach
      // Outlook's upload server at all; later, the connection dropped.
      throw new MailError(
        "provider",
        start === 0
          ? `“${filename}” couldn’t be uploaded: Outlook’s upload server didn’t answer.`
          : `The connection dropped while uploading “${filename}”.`,
        {
          cause: error,
          reason:
            start === 0
              ? "attachmentUploadBlocked"
              : "attachmentUploadInterrupted",
          params: { name: filename },
        },
      );
    }
  }
  return undefined;
}

/** Every attachment at `path`, with its metadata. */
export async function listAttachments(
  http: GraphHttp,
  path: string,
  signal?: AbortSignal,
): Promise<GraphAttachment[]> {
  const found: GraphAttachment[] = [];
  let next: URL | undefined = http.url(path, { $select: ATTACHMENT_SELECT });
  while (next) {
    const page: GraphPage<GraphAttachment> = await http.get<
      GraphPage<GraphAttachment>
    >(next, undefined, signal);
    found.push(...(page.value ?? []));
    const link = page["@odata.nextLink"];
    next = link ? new URL(link) : undefined;
  }
  return found;
}
