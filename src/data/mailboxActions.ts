import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useAccountRegistry } from "../accounts/context";
import type { AccountRegistry } from "../accounts/AccountRegistry";
import { MailError } from "../core/errors";
import type { AccountId, MailboxId, MessageId } from "../core/ids";
import type { Mailbox, Message, Thread } from "../core/model";
import type { MailboxChange, NewMailbox } from "../core/provider";
import { queryKeys } from "./keys";
import { inOrder } from "./mailQueue";
import type { MessageListData, ThreadListData } from "./optimistic";
import { pauseReloads } from "./reloads";

/**
 * The user's own mailboxes, which can be renamed, recoloured, moved, hidden
 * and deleted: labels and folders without a role that messages can go into.
 */
export function isOwnMailbox(mailbox: Mailbox): boolean {
  return (
    mailbox.selectable &&
    mailbox.assignable &&
    mailbox.role === undefined &&
    mailbox.kind !== "view"
  );
}

/**
 * Mailboxes others can be nested in: the user's own, grouping nodes that
 * only exist because something is nested in them (Gmail's implied parents),
 * and in folder accounts Inbox and Archive (Outlook keeps folders in them).
 */
export function isNestable(mailbox: Mailbox): boolean {
  if (
    mailbox.kind === "folder" &&
    (mailbox.role === "inbox" || mailbox.role === "archive")
  )
    return true;
  return (
    mailbox.kind !== "view" &&
    mailbox.role === undefined &&
    (isOwnMailbox(mailbox) || (!mailbox.selectable && !mailbox.assignable))
  );
}

/** Names from the top level down to `mailbox`, e.g. ["Work", "Clients"]. */
export function mailboxPath(
  mailbox: Mailbox,
  mailboxes: readonly Mailbox[],
): string[] {
  const byId = new Map(mailboxes.map((m) => [m.id, m]));
  const names = [mailbox.name];
  const seen = new Set([mailbox.id]);
  let parent =
    mailbox.parentId === undefined ? undefined : byId.get(mailbox.parentId);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    names.unshift(parent.name);
    parent =
      parent.parentId === undefined ? undefined : byId.get(parent.parentId);
  }
  return names;
}

/** `mailbox` and every mailbox nested in it, at any depth. */
export function subtreeIds(
  id: MailboxId,
  mailboxes: readonly Mailbox[],
): Set<MailboxId> {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const mailbox of mailboxes) {
      if (
        mailbox.parentId !== undefined &&
        ids.has(mailbox.parentId) &&
        !ids.has(mailbox.id)
      ) {
        ids.add(mailbox.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** The change that undoes `change` on a mailbox that looked like `before`. */
export function inverseChange(
  before: Mailbox,
  change: MailboxChange,
): MailboxChange {
  return {
    ...(change.name === undefined ? {} : { name: before.name }),
    ...(change.parentId === undefined
      ? {}
      : { parentId: before.parentId ?? null }),
    ...(change.color === undefined ? {} : { color: before.color ?? null }),
    ...(change.hidden === undefined ? {} : { hidden: before.hidden }),
  };
}

/** `mailbox` with `change` applied. */
export function applyMailboxChange(
  mailbox: Mailbox,
  change: MailboxChange,
): Mailbox {
  const { parentId, color, ...rest } = mailbox;
  const nextParent =
    change.parentId === undefined ? parentId : (change.parentId ?? undefined);
  const nextColor =
    change.color === undefined ? color : (change.color ?? undefined);
  return {
    ...rest,
    ...(change.name === undefined ? {} : { name: change.name.trim() }),
    ...(change.hidden === undefined ? {} : { hidden: change.hidden }),
    ...(nextParent === undefined ? {} : { parentId: nextParent }),
    ...(nextColor === undefined ? {} : { color: nextColor }),
  };
}

/** Creates, changes and deletes the user's own mailboxes (labels, folders). */
export interface MailboxActions {
  /** Creates a mailbox; it's in the cached list once this resolves. */
  readonly create: (accountId: AccountId, spec: NewMailbox) => Promise<Mailbox>;
  /**
   * Changes a mailbox right away in the cache; rolled back if the provider
   * refuses. Resolves with the changed mailbox once the cached list is up to
   * date: its id may be a new one (IMAP folders are named by their path).
   */
  readonly update: (
    accountId: AccountId,
    id: MailboxId,
    change: MailboxChange,
  ) => Promise<Mailbox>;
  /**
   * Deletes a mailbox: it leaves the cached list and every cached message
   * right away (nested ones move up a level until the list reloads), and
   * comes back if the provider refuses. Can't be undone.
   */
  readonly remove: (accountId: AccountId, id: MailboxId) => Promise<void>;
}

interface UpdateVariables {
  readonly accountId: AccountId;
  readonly id: MailboxId;
  readonly change: MailboxChange;
}

interface RemoveVariables {
  readonly accountId: AccountId;
  readonly id: MailboxId;
}

interface CreateVariables {
  readonly accountId: AccountId;
  readonly spec: NewMailbox;
}

function providerOf(registry: AccountRegistry, accountId: AccountId) {
  const handle = registry.get(accountId);
  if (!handle)
    throw new MailError(
      "auth-required",
      "This account is no longer connected.",
      { reason: "notConnected" },
    );
  return handle.provider;
}

/** Stops reloads of the mailboxes and lists: they'd overwrite the optimistic state. */
const pause = (queryClient: QueryClient, accountId: AccountId) =>
  pauseReloads(
    queryClient,
    queryKeys.mailboxes(accountId),
    [...queryKeys.account(accountId), "messages"],
    [...queryKeys.account(accountId), "threads"],
  );

/** Changes the cached mailbox list. */
const patchMailboxes = (
  queryClient: QueryClient,
  accountId: AccountId,
  change: (mailboxes: readonly Mailbox[]) => readonly Mailbox[],
) => {
  queryClient.setQueryData<readonly Mailbox[]>(
    queryKeys.mailboxes(accountId),
    (mailboxes) => mailboxes && change(mailboxes),
  );
};

/** Changes the memberships of every cached copy of the account's messages. */
function patchMemberships(
  queryClient: QueryClient,
  accountId: AccountId,
  change: (id: MessageId, now: readonly MailboxId[]) => readonly MailboxId[],
) {
  const patched = <
    T extends {
      readonly id: MessageId;
      readonly mailboxIds: readonly MailboxId[];
    },
  >(
    item: T,
  ): T => {
    const mailboxIds = change(item.id, item.mailboxIds);
    return mailboxIds === item.mailboxIds ? item : { ...item, mailboxIds };
  };
  const account = queryKeys.account(accountId);
  queryClient.setQueriesData<MessageListData>(
    { queryKey: [...account, "messages"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.map(patched),
        })),
      },
  );
  queryClient.setQueriesData<ThreadListData>(
    { queryKey: [...account, "threads"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.map((thread) => ({
            ...thread,
            messages: thread.messages.map(patched),
          })),
        })),
      },
  );
  queryClient.setQueriesData<Thread>(
    { queryKey: [...account, "thread"] },
    (thread) => thread && { ...thread, messages: thread.messages.map(patched) },
  );
  queryClient.setQueriesData<Message>(
    { queryKey: [...account, "message"] },
    (message) => message && patched(message),
  );
}

/** Takes a mailbox off every cached message; returns the ones that had it. */
function stripMailbox(
  queryClient: QueryClient,
  accountId: AccountId,
  id: MailboxId,
): ReadonlySet<MessageId> {
  const stripped = new Set<MessageId>();
  patchMemberships(queryClient, accountId, (message, now) => {
    if (!now.includes(id)) return now;
    stripped.add(message);
    return now.filter((mailbox) => mailbox !== id);
  });
  return stripped;
}

/** The app's {@link MailboxActions}. */
export function useMailboxActions(): MailboxActions {
  const queryClient = useQueryClient();
  const registry = useAccountRegistry();
  const refresh = (accountId: AccountId) => {
    // Outlook's categories are its events' colours, too.
    void queryClient.invalidateQueries({
      queryKey: queryKeys.eventColors(accountId),
    });
    return queryClient.invalidateQueries({
      queryKey: queryKeys.mailboxes(accountId),
    });
  };

  const { mutateAsync: create } = useMutation({
    mutationFn: ({ accountId, spec }: CreateVariables) =>
      providerOf(registry, accountId).createMailbox(spec),
    onSuccess: (mailbox, { accountId }) => {
      queryClient.setQueryData<readonly Mailbox[]>(
        queryKeys.mailboxes(accountId),
        (mailboxes) => mailboxes && [...mailboxes, mailbox],
      );
    },
    onSettled: (_data, _error, { accountId }) => refresh(accountId),
  });

  const { mutateAsync: update } = useMutation({
    mutationFn: ({ accountId, id, change }: UpdateVariables) => {
      const provider = providerOf(registry, accountId);
      return inOrder(queryClient, accountId, "all", () =>
        provider.updateMailbox(id, change),
      );
    },
    onMutate: async ({ accountId, id, change }) => {
      const resume = await pause(queryClient, accountId);
      const before = queryClient
        .getQueryData<readonly Mailbox[]>(queryKeys.mailboxes(accountId))
        ?.find((mailbox) => mailbox.id === id);
      patchMailboxes(queryClient, accountId, (mailboxes) =>
        mailboxes.map((mailbox) =>
          mailbox.id === id ? applyMailboxChange(mailbox, change) : mailbox,
        ),
      );
      return { before, resume };
    },
    onError: (_error, { accountId, id, change }, context) => {
      const before = context?.before;
      if (!before) return;
      const back = inverseChange(before, change);
      patchMailboxes(queryClient, accountId, (mailboxes) =>
        mailboxes.map((mailbox) =>
          mailbox.id === id ? applyMailboxChange(mailbox, back) : mailbox,
        ),
      );
    },
    onSettled: (_data, _error, { accountId }, context) => {
      context?.resume();
      return refresh(accountId);
    },
  });

  const { mutateAsync: remove } = useMutation({
    mutationFn: ({ accountId, id }: RemoveVariables) => {
      const provider = providerOf(registry, accountId);
      return inOrder(queryClient, accountId, "all", () =>
        provider.deleteMailbox(id),
      );
    },
    onMutate: async ({ accountId, id }) => {
      const resume = await pause(queryClient, accountId);
      const mailboxes = queryClient.getQueryData<readonly Mailbox[]>(
        queryKeys.mailboxes(accountId),
      );
      const gone = mailboxes?.find((mailbox) => mailbox.id === id);
      /** Those directly in it, which move up a level. */
      const nested = new Set(
        mailboxes?.flatMap((mailbox) =>
          mailbox.parentId === id ? [mailbox.id] : [],
        ),
      );
      const at = mailboxes?.findIndex((mailbox) => mailbox.id === id) ?? -1;
      patchMailboxes(queryClient, accountId, (current) =>
        current.flatMap((mailbox) => {
          if (mailbox.id === id) return [];
          if (mailbox.parentId !== id) return [mailbox];
          const { parentId: _parent, ...rest } = mailbox;
          return [
            gone?.parentId === undefined
              ? rest
              : { ...rest, parentId: gone.parentId },
          ];
        }),
      );
      const messages = stripMailbox(queryClient, accountId, id);
      return { gone, at, nested, messages, resume };
    },
    onError: (_error, { accountId, id }, context) => {
      const gone = context?.gone;
      if (!gone) return;
      const { at, nested, messages } = context;
      patchMailboxes(queryClient, accountId, (current) =>
        current.some((mailbox) => mailbox.id === id)
          ? current
          : current
              .map((mailbox) =>
                nested.has(mailbox.id) ? { ...mailbox, parentId: id } : mailbox,
              )
              .toSpliced(at, 0, gone),
      );
      patchMemberships(queryClient, accountId, (message, now) =>
        messages.has(message) && !now.includes(id) ? [...now, id] : now,
      );
    },
    onSuccess: (_data, { accountId, id }) => {
      for (const queryKey of [
        queryKeys.messages(accountId, id),
        queryKeys.threads(accountId, id),
      ])
        queryClient.removeQueries({ queryKey });
    },
    onSettled: (_data, _error, { accountId }, context) => {
      context?.resume();
      return refresh(accountId);
    },
  });

  return useMemo(
    (): MailboxActions => ({
      create: (accountId, spec) => create({ accountId, spec }),
      update: (accountId, id, change) => update({ accountId, id, change }),
      remove: (accountId, id) => remove({ accountId, id }),
    }),
    [create, update, remove],
  );
}
