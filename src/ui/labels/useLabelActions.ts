import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { AccountId, MailboxId } from "../../core/ids";
import type { Mailbox, MailboxKind } from "../../core/model";
import type { MailboxChange, NewMailbox } from "../../core/provider";
import {
  inverseChange,
  isNestable,
  mailboxPath,
  subtreeIds,
  useMailboxActions,
} from "../../data/mailboxActions";
import { cachedMailboxes } from "../../data/mutations";
import { useRouter, useUiStore } from "../../state/context";
import type { ConfirmAction } from "../../state/uiStore";
import { MailError } from "../../core/errors";
import { errorMessage } from "../common/errorMessage";
import { useT, type I18n } from "../../i18n/context";
import { useAccountRegistry } from "../../accounts/context";
import { mailboxTexts } from "./mailboxTexts";

/** The confirmed action of a "delete label" confirmation. */
export type DeleteLabelAction = Extract<
  ConfirmAction,
  { readonly kind: "delete-label" }
>;

/** Label management with toasts, undo and confirmation. */
export interface LabelActions {
  /**
   * Creates a label. With `undoable`, the toast offers Undo (which deletes
   * it again). Rejects with the reason; callers show it.
   */
  readonly create: (
    accountId: AccountId,
    spec: NewMailbox,
    options?: { readonly undoable?: boolean },
  ) => Promise<Mailbox>;
  /**
   * Creates the label at a path typed by the user ("Work/2026"), nested in
   * the existing labels along it; missing ones on the way are created too.
   */
  readonly createPath: (
    accountId: AccountId,
    path: readonly string[],
    kind?: MailboxKind,
  ) => Promise<Mailbox>;
  /** Changes a label; the toast offers Undo. Rejects with the reason. */
  readonly edit: (
    accountId: AccountId,
    mailbox: Mailbox,
    change: MailboxChange,
  ) => Promise<void>;
  /** Hides a label from the folder list or shows it again (undoable). */
  readonly toggleHidden: (accountId: AccountId, mailbox: Mailbox) => void;
  /** Asks for confirmation before deleting. */
  readonly requestDelete: (accountId: AccountId, mailbox: Mailbox) => void;
  /** Deletes, after the user confirmed. */
  readonly runDelete: (action: DeleteLabelAction) => void;
}

/** Splits a typed path into names: "Work / 2026" → ["Work", "2026"]. */
export function splitPath(text: string): string[] {
  return text
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Where a typed path ends up: the deepest existing mailbox along it (that
 * labels can be nested in) and the names still missing below it.
 */
export function resolvePath(
  path: readonly string[],
  mailboxes: readonly Mailbox[],
): { readonly parentId?: MailboxId; readonly missing: readonly string[] } {
  const key = (names: readonly string[]) =>
    names.map((name) => name.toLowerCase()).join("/");
  const byPath = new Map(
    mailboxes
      .filter(isNestable)
      .map((mailbox) => [key(mailboxPath(mailbox, mailboxes)), mailbox.id]),
  );
  for (let length = path.length; length > 0; length--) {
    const found = byPath.get(key(path.slice(0, length)));
    if (found !== undefined)
      return { parentId: found, missing: path.slice(length) };
  }
  return { missing: path };
}

/** A mailbox and the list it's in. */
interface Rooted {
  readonly id: MailboxId;
  readonly mailboxes: readonly Mailbox[];
}

/**
 * The mailbox at the same place below `after` that `id` has below
 * `before`, by the names on the way (`after` itself for `before` itself);
 * undefined if `id` isn't in there.
 */
export function sameBelow(
  before: Rooted,
  id: MailboxId,
  after: Rooted,
): MailboxId | undefined {
  const names: string[] = [];
  for (let at = id; at !== before.id;) {
    const mailbox = before.mailboxes.find((candidate) => candidate.id === at);
    // The top level, or going round in circles.
    if (
      mailbox?.parentId === undefined ||
      names.length > before.mailboxes.length
    )
      return undefined;
    names.unshift(mailbox.name);
    at = mailbox.parentId;
  }
  return names.reduce<MailboxId | undefined>(
    (parent, name) =>
      after.mailboxes.find(
        (mailbox) => mailbox.parentId === parent && mailbox.name === name,
      )?.id,
    after.id,
  );
}

/** What a change did, for its toast. */
function describe(
  before: Mailbox,
  change: MailboxChange,
  mailboxes: readonly Mailbox[],
  l: I18n["labels"],
): string {
  const fields = Object.keys(change).length;
  const name = change.name?.trim() ?? before.name;
  if (fields !== 1) return l.saved(name);
  if (change.name !== undefined) return l.renamed(before.name, name);
  if (change.parentId !== undefined) {
    const parent = mailboxes.find((m) => m.id === change.parentId);
    return parent ? l.movedUnder(name, parent.name) : l.movedToTop(name);
  }
  if (change.color !== undefined)
    return change.color ? l.colourChanged(name) : l.colourRemoved(name);
  return change.hidden ? l.hiddenNow(name) : l.shownAgain(name);
}

/** The app's {@link LabelActions}. */
export function useLabelActions(): LabelActions {
  const actions = useMailboxActions();
  const queryClient = useQueryClient();
  const store = useUiStore();
  const router = useRouter();
  const registry = useAccountRegistry();
  const t = useT();

  return useMemo((): LabelActions => {
    /** Label, folder or category wording, by the account and the kind. */
    const textsOf = (accountId: AccountId, kind?: MailboxKind) =>
      mailboxTexts(t, registry.get(accountId)?.provider.capabilities, kind);
    const kindOf = (accountId: AccountId, mailboxId: MailboxId) =>
      cachedMailboxes(queryClient, accountId).find(
        (mailbox) => mailbox.id === mailboxId,
      )?.kind;
    const showError = (prefix: string) => (error: unknown) => {
      store.getState().showToast({
        message: `${prefix}: ${errorMessage(error, t)}`,
        tone: "error",
      });
    };

    /**
     * Changes a mailbox. If that gives it (and the ones in it) another id,
     * as with IMAP folders, which are named by their path, the open one
     * stays open under its new id.
     */
    const update = async (
      accountId: AccountId,
      id: MailboxId,
      change: MailboxChange,
    ): Promise<Mailbox> => {
      const before = cachedMailboxes(queryClient, accountId);
      const changed = await actions.update(accountId, id, change);
      if (changed.id === id) return changed;
      const route = router.getRoute();
      if (route?.accountId !== accountId || route.unified) return changed;
      const open = sameBelow({ id, mailboxes: before }, route.mailboxId, {
        id: changed.id,
        mailboxes: cachedMailboxes(queryClient, accountId),
      });
      if (open !== undefined)
        router.navigate({ ...route, mailboxId: open }, { replace: true });
      return changed;
    };

    const edit: LabelActions["edit"] = async (accountId, mailbox, change) => {
      const mailboxes = cachedMailboxes(queryClient, accountId);
      const { id } = await update(accountId, mailbox.id, change);
      const inverse = inverseChange(mailbox, change);
      store.getState().showToast({
        message: describe(
          mailbox,
          change,
          mailboxes,
          textsOf(accountId, mailbox.kind),
        ),
        tone: "info",
        revert: () => {
          update(accountId, id, inverse).catch(
            showError(t.actions.couldntUndo),
          );
        },
      });
    };

    return {
      create: async (accountId, spec, { undoable = false } = {}) => {
        const mailbox = await actions.create(accountId, spec);
        store.getState().showToast({
          message: textsOf(accountId, mailbox.kind).created(mailbox.name),
          tone: "info",
          ...(undoable
            ? {
                revert: () => {
                  actions
                    .remove(accountId, mailbox.id)
                    .catch(showError(t.actions.couldntUndo));
                },
              }
            : {}),
        });
        return mailbox;
      },

      createPath: async (accountId, path, kind) => {
        // Outlook categories don't nest: one, named as typed.
        if (
          kind === "label" &&
          registry
            .get(accountId)
            ?.provider.capabilities.mailboxKinds.includes("folder")
        )
          return actions.create(accountId, { name: path.join("/"), kind });
        const { parentId, missing } = resolvePath(
          path,
          cachedMailboxes(queryClient, accountId),
        );
        let parent = parentId;
        let created: Mailbox | undefined;
        for (const name of missing) {
          created = await actions.create(accountId, {
            name,
            ...(parent === undefined ? {} : { parentId: parent }),
          });
          parent = created.id;
        }
        if (!created) {
          const name = path.join("/");
          throw new MailError(
            "provider",
            `There’s already a label called “${name}”.`,
            {
              reason: "labelExists",
              params: { name },
            },
          );
        }
        return created;
      },

      edit,

      toggleHidden: (accountId, mailbox) => {
        edit(accountId, mailbox, { hidden: !mailbox.hidden }).catch(
          showError(textsOf(accountId, mailbox.kind).couldntChange),
        );
      },

      requestDelete: (accountId, mailbox) => {
        const mailboxes = cachedMailboxes(queryClient, accountId);
        const nested = subtreeIds(mailbox.id, mailboxes).size > 1;
        const l = textsOf(accountId, mailbox.kind);
        store.getState().setConfirm({
          title: l.deleteTitle(mailbox.name),
          message: l.deleteMessage(nested),
          confirmLabel: l.deleteLabel,
          action: {
            kind: "delete-label",
            accountId,
            mailboxId: mailbox.id,
            name: mailbox.name,
          },
        });
      },

      runDelete: ({ accountId, mailboxId, name }) => {
        const l = textsOf(accountId, kindOf(accountId, mailboxId));
        const state = store.getState();
        state.setConfirm(null);
        state.setContextMenu(null);
        const dialog = state.labelDialog;
        if (dialog?.mode === "edit" && dialog.mailboxId === mailboxId)
          state.setLabelDialog(null);
        // Don't stay in a mailbox that's about to vanish.
        const route = router.getRoute();
        if (route?.accountId === accountId && route.mailboxId === mailboxId) {
          const inbox = cachedMailboxes(queryClient, accountId).find(
            (mailbox) => mailbox.role === "inbox",
          );
          router.navigate(inbox ? { accountId, mailboxId: inbox.id } : null, {
            replace: true,
          });
        }
        actions.remove(accountId, mailboxId).then(
          () => {
            store.getState().showToast({
              message: l.deleted(name),
              tone: "info",
            });
          },
          showError(l.couldntDelete(name)),
        );
      },
    };
  }, [actions, queryClient, registry, router, store, t]);
}
