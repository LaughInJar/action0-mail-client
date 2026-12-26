import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAccountRegistry } from "../accounts/context";
import type { AccountRegistry } from "../accounts/AccountRegistry";
import { focusViews, inboxListOf } from "../core/focus";
import type {
  AccountId,
  MailboxId,
  MessageId,
  SyncToken,
  ThreadId,
} from "../core/ids";
import type {
  Mailbox,
  Message,
  MessageSummary,
  Thread,
  ThreadSummary,
} from "../core/model";
import type { ChangeSet, MailProvider } from "../core/provider";
import { listSpecOfKey, queryKeys } from "./keys";
import { changesMade } from "./mailQueue";
import {
  applyServerChanges,
  applyServerChangesToThreads,
  isolatingMailboxes,
  startingThreads,
  threadIdOf,
  type MessageListData,
  type ThreadListData,
} from "./optimistic";

/** New mail found by a check: unread Inbox messages not sent by the account itself. */
export interface Arrivals {
  readonly accountId: AccountId;
  readonly inboxId: MailboxId;
  readonly messages: readonly MessageSummary[];
}

/**
 * The arrivals that count as new mail: with the Inbox split (Outlook's
 * Focused Inbox; `focusSetting` is the account's switch), only Focused's,
 * leading there; undefined if none are left.
 */
export function inboxArrivals(
  arrivals: Arrivals,
  mailboxes: readonly Mailbox[],
  focusSetting: boolean | undefined,
): Arrivals | undefined {
  const list = inboxListOf(mailboxes, focusSetting);
  if (!list || list.id !== focusViews(mailboxes)?.focused.id) return arrivals;
  const messages = arrivals.messages.filter(
    (message) => message.focus !== "other",
  );
  return messages.length > 0
    ? { ...arrivals, inboxId: list.id, messages }
    : undefined;
}

/** Keeps the cache of each account in step with the provider. */
export interface MailSync {
  /**
   * Asks the account's provider what changed and applies it to the cache.
   * Checks of one account never overlap. Skipped (and repeated next time)
   * while the session can't make requests or a change of the app's own is
   * still on its way.
   */
  readonly check: (accountId: AccountId) => Promise<Arrivals | undefined>;
  /** Hears of every check that got through, with the new mail it found. */
  readonly onChecked: (
    listener: (accountId: AccountId, arrivals: Arrivals | undefined) => void,
  ) => () => void;
}

/** At most this many messages count as known (see {@link unreadInbox}). */
const MAX_KNOWN = 100;

/** The unread Inbox messages of an account in the cached lists, oldest first (the newest 100). */
export function unreadInbox(
  queryClient: QueryClient,
  accountId: AccountId,
): MessageId[] {
  const account = queryKeys.account(accountId);
  const inbox = queryClient
    .getQueryData<readonly Mailbox[]>(queryKeys.mailboxes(accountId))
    ?.find((mailbox) => mailbox.role === "inbox");
  if (!inbox) return [];
  const listed = [
    ...queryClient
      .getQueriesData<MessageListData>({ queryKey: [...account, "messages"] })
      .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? []),
    ...queryClient
      .getQueriesData<ThreadListData>({ queryKey: [...account, "threads"] })
      .flatMap(
        ([, data]) =>
          data?.pages.flatMap((page) =>
            page.items.flatMap((thread) => thread.messages),
          ) ?? [],
      ),
  ];
  const unread = new Map(
    listed
      .filter(
        (message) =>
          !message.flags.seen && message.mailboxIds.includes(inbox.id),
      )
      .map((message) => [message.id, Date.parse(message.receivedAt)] as const),
  );
  return [...unread]
    .sort(([, a], [, b]) => a - b)
    .slice(-MAX_KNOWN)
    .map(([id]) => id);
}

const instances = new WeakMap<QueryClient, MailSync>();

/** The app's {@link MailSync}. */
export function useMailSyncService(): MailSync {
  const queryClient = useQueryClient();
  const registry = useAccountRegistry();
  return useMemo(() => {
    let sync = instances.get(queryClient);
    if (!sync) {
      sync = createMailSync(queryClient, registry);
      instances.set(queryClient, sync);
    }
    return sync;
  }, [queryClient, registry]);
}

/** Conversations loaded at most for one check; with more, the lists reload. */
const MAX_WHOLE_THREADS = 25;

/** How often a check starts again because a change of the app's own came in between. */
const MAX_ATTEMPTS = 3;

/** Conversations by id, for rows that new mail starts. */
type WholeThreads = ReadonlyMap<ThreadId, ThreadSummary>;

/** The conversation lists of an account that are loaded (searches left out). */
function threadListsOf(queryClient: QueryClient, accountId: AccountId) {
  const mailboxes =
    queryClient.getQueryData<readonly Mailbox[]>(
      queryKeys.mailboxes(accountId),
    ) ?? [];
  return queryClient
    .getQueriesData<ThreadListData>({
      queryKey: [...queryKeys.account(accountId), "threads"],
    })
    .flatMap(([key, data]) => {
      const spec = listSpecOfKey(key);
      const mailbox = mailboxes.find((m) => m.id === spec?.mailboxId);
      return data && spec && mailbox && spec.search === undefined
        ? [{ data, spec, mailbox }]
        : [];
    });
}

/**
 * The whole conversations that the changes start rows for: from another
 * cached list, else loaded; undefined if some can't be had (or too many).
 */
async function wholeThreads(
  queryClient: QueryClient,
  provider: MailProvider,
  accountId: AccountId,
  { changes }: ChangeSet,
): Promise<WholeThreads | undefined> {
  const lists = threadListsOf(queryClient, accountId);
  if (lists.length === 0) return new Map();
  const isolating = isolatingMailboxes(
    queryClient.getQueryData<readonly Mailbox[]>(
      queryKeys.mailboxes(accountId),
    ) ?? [],
  );
  const wanted = new Set(
    lists.flatMap(({ data, spec, mailbox }) =>
      startingThreads(data, mailbox, changes, isolating, spec.order),
    ),
  );
  const whole = new Map<ThreadId, ThreadSummary>();
  for (const { data } of lists)
    for (const page of data.pages)
      for (const thread of page.items)
        if (wanted.has(thread.id)) whole.set(thread.id, thread);
  const missing = [...wanted].filter((id) => !whole.has(id));
  if (missing.length > MAX_WHOLE_THREADS) return undefined;
  try {
    for (const thread of await Promise.all(
      missing.map((id) => provider.getThread(id)),
    ))
      whole.set(thread.id, thread);
    return whole;
  } catch {
    return undefined;
  }
}

/** Creates a {@link MailSync}; see {@link useMailSyncService}. */
export function createMailSync(
  queryClient: QueryClient,
  registry: AccountRegistry,
): MailSync {
  const tokens = new Map<AccountId, SyncToken>();
  const running = new Map<AccountId, Promise<Arrivals | undefined>>();
  const listeners = new Set<Parameters<MailSync["onChecked"]>[0]>();

  const apply = (
    accountId: AccountId,
    set: ChangeSet,
    whole: WholeThreads | undefined,
  ): Arrivals | undefined => {
    const account = [...queryKeys.account(accountId)];
    if (set.reset) {
      void queryClient.invalidateQueries({ queryKey: account });
      return undefined;
    }
    if (set.changes.length === 0) return undefined;

    const mailboxes =
      queryClient.getQueryData<readonly Mailbox[]>(
        queryKeys.mailboxes(accountId),
      ) ?? [];
    const isolating = isolatingMailboxes(mailboxes);
    for (const [key, data] of queryClient.getQueriesData<MessageListData>({
      queryKey: [...account, "messages"],
    })) {
      const spec = listSpecOfKey(key);
      if (!data || !spec) continue;
      // Whether a message matches a search is the provider's call.
      if (spec.search !== undefined) {
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
        continue;
      }
      const mailbox = mailboxes.find((m) => m.id === spec.mailboxId);
      if (mailbox)
        queryClient.setQueryData(
          key,
          applyServerChanges(data, mailbox, set.changes, isolating, spec.order),
        );
    }
    for (const [key, data] of queryClient.getQueriesData<ThreadListData>({
      queryKey: [...account, "threads"],
    })) {
      const spec = listSpecOfKey(key);
      if (!data || !spec) continue;
      // Or a row would only hold a conversation's new messages.
      if (spec.search !== undefined || whole === undefined) {
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
        continue;
      }
      const mailbox = mailboxes.find((m) => m.id === spec.mailboxId);
      if (mailbox)
        queryClient.setQueryData(
          key,
          applyServerChangesToThreads(
            data,
            mailbox,
            set.changes,
            isolating,
            spec.order,
            whole,
          ),
        );
    }
    // Open conversations with a change reload (new messages appear at the end).
    const changedThreads = new Set(
      set.changes.flatMap((change) =>
        change.kind === "removed" ? [] : [threadIdOf(change.message)],
      ),
    );
    const removed = new Set(
      set.changes.flatMap((change) =>
        change.kind === "removed" ? [change.id] : [],
      ),
    );
    for (const [key, thread] of queryClient.getQueriesData<Thread>({
      queryKey: [...account, "thread"],
    }))
      if (
        thread &&
        (changedThreads.has(thread.id) ||
          thread.messages.some((message) => removed.has(message.id)))
      )
        void queryClient.invalidateQueries({ queryKey: key, exact: true });

    for (const change of set.changes) {
      if (change.kind === "removed") continue;
      const { id, mailboxIds, flags, focus, snoozedUntil, backFromSnooze } =
        change.message;
      queryClient.setQueryData<Message>(
        queryKeys.message(accountId, id),
        (message) => {
          if (!message) return undefined;
          const {
            snoozedUntil: _until,
            backFromSnooze: _back,
            ...rest
          } = message;
          return {
            ...rest,
            mailboxIds,
            flags,
            ...(focus === undefined ? {} : { focus }),
            // Snoozed, brought back or taken out elsewhere.
            ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
            ...(backFromSnooze ? { backFromSnooze } : {}),
          };
        },
      );
    }
    void queryClient.invalidateQueries({
      queryKey: queryKeys.mailboxes(accountId),
    });

    const inbox = mailboxes.find((mailbox) => mailbox.role === "inbox");
    const me = registry.get(accountId)?.account.email.toLowerCase();
    const arrived = set.changes.flatMap((change) =>
      change.kind === "added" &&
      inbox !== undefined &&
      !change.message.flags.seen &&
      change.message.mailboxIds.includes(inbox.id) &&
      !change.message.mailboxIds.some((id) => isolating.has(id)) &&
      change.message.from?.address.toLowerCase() !== me
        ? [change.message]
        : [],
    );
    return inbox && arrived.length > 0
      ? { accountId, inboxId: inbox.id, messages: arrived }
      : undefined;
  };

  const run = async (accountId: AccountId) => {
    const handle = registry.get(accountId);
    // Our own optimistic changes would be overwritten by older server state.
    if (handle?.auth.status !== "signed-in" || queryClient.isMutating() > 0)
      return undefined;
    const { provider } = handle;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const before = changesMade(queryClient, accountId);
      const set = await provider.changesSince(tokens.get(accountId));
      const whole = set.reset
        ? undefined
        : await wholeThreads(queryClient, provider, accountId, set);
      // A change started meanwhile: keep the old token and try again later.
      if (queryClient.isMutating() > 0) return undefined;
      // One came and went: what was read may be from before it. Read again.
      if (changesMade(queryClient, accountId) !== before) continue;
      tokens.set(accountId, set.token);
      const arrivals = apply(accountId, set, whole);
      for (const listener of [...listeners]) listener(accountId, arrivals);
      return arrivals;
    }
    return undefined;
  };

  return {
    check: (accountId) => {
      const current = running.get(accountId);
      if (current) return current;
      const next = run(accountId).finally(() => {
        running.delete(accountId);
      });
      running.set(accountId, next);
      return next;
    },
    onChecked: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
