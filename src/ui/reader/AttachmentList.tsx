import { fileAttachments } from "../../core/attachments";
import type { AccountId } from "../../core/ids";
import type { Message } from "../../core/model";
import { useFetchAttachment } from "../../data/hooks";
import { useT } from "../../i18n/context";
import { FileList } from "../common/FileList";

/** Attachments of a message, except inline images that the body shows. */
export function AttachmentList({
  accountId,
  message,
}: {
  accountId: AccountId;
  message: Message;
}) {
  const fetchFile = useFetchAttachment();
  const t = useT();
  const attachments = fileAttachments(message);
  if (attachments.length === 0) return null;
  return (
    <section
      aria-label={t.reader.attachments}
      className="border-t border-zinc-200 px-4 py-4 sm:px-6 dark:border-zinc-800"
    >
      <h2 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
        {t.reader.attachmentCount(attachments.length)}
      </h2>
      <FileList
        files={attachments}
        load={(attachment) => fetchFile(accountId, message.id, attachment.id)}
      />
    </section>
  );
}
