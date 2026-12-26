import type { AccountId } from "../../core/ids";
import type { Mailbox } from "../../core/model";
import { subtreeIds } from "../../data/mailboxActions";
import type { I18n } from "../../i18n/context";
import type { ConfirmState } from "../../state/uiStore";

/**
 * How many folders emptying a mailbox deletes with it: those in the Trash
 * of a folder account, at any depth (labels don't go into the Trash).
 */
export function foldersEmptied(
  mailbox: Mailbox,
  mailboxes: readonly Mailbox[],
): number {
  return mailbox.role === "trash" && mailbox.kind === "folder"
    ? subtreeIds(mailbox.id, mailboxes).size - 1
    : 0;
}

/** The question before Trash or Spam is emptied; it names the folders that go too. */
export function confirmEmpty(
  t: I18n,
  accountId: AccountId,
  mailbox: Mailbox,
  mailboxes: readonly Mailbox[],
  name: string = mailbox.name,
): ConfirmState {
  const a = t.actions;
  return {
    title: a.emptyTitle(name),
    message: a.emptyMessage(name, foldersEmptied(mailbox, mailboxes)),
    confirmLabel: a.empty(name),
    action: { kind: "empty", accountId, mailboxId: mailbox.id, name },
  };
}
