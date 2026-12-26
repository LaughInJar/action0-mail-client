import type { MessageSummary } from "../../core/model";
import type { ListRow } from "../../data/listRows";
import type { ListSource } from "../../data/unified";

/** A conversation as one message: read if all are, starred if any is. */
export function summaryOf(row: ListRow): MessageSummary {
  const { thread, summary } = row;
  if (!thread) return summary;
  return {
    ...summary,
    flags: {
      seen: thread.messages.every((message) => message.flags.seen),
      flagged: thread.messages.some((message) => message.flags.flagged),
    },
  };
}

/** Whether Archive applies to a row: something of it is in the Inbox. */
export function isArchivable(
  row: ListRow,
  source: ListSource | undefined,
): boolean {
  const inbox = source?.mailboxes?.find((m) => m.role === "inbox")?.id;
  const messages = row.thread?.messages ?? [row.summary];
  return (
    inbox !== undefined &&
    messages.some((message) => message.mailboxIds.includes(inbox))
  );
}
