import type { QueryClient } from "@tanstack/react-query";
import type { AccountId, MessageId } from "../core/ids";

/** Which messages a change is about; `all`: every message of the account. */
export type Affected = readonly MessageId[] | "all";

interface Running {
  readonly ids: ReadonlySet<MessageId> | "all";
  /** Settles with the change; never rejects. */
  readonly done: Promise<unknown>;
}

interface AccountQueue {
  running: readonly Running[];
  /** Changes started and finished so far. */
  made: number;
}

const queues = new WeakMap<QueryClient, Map<AccountId, AccountQueue>>();

function queueOf(queryClient: QueryClient, accountId: AccountId): AccountQueue {
  let accounts = queues.get(queryClient);
  if (!accounts) {
    accounts = new Map();
    queues.set(queryClient, accounts);
  }
  let queue = accounts.get(accountId);
  if (!queue) {
    queue = { running: [], made: 0 };
    accounts.set(accountId, queue);
  }
  return queue;
}

const overlap = (a: Running["ids"], b: Running["ids"]): boolean =>
  a === "all" || b === "all" || [...a].some((id) => b.has(id));

/**
 * Runs a change once the earlier ones on the same messages are done, so an
 * action and its quick undo reach the server in the order they were made.
 * Changes of other messages run side by side; an earlier one that fails
 * doesn't keep this one.
 */
export function inOrder<T>(
  queryClient: QueryClient,
  accountId: AccountId,
  affected: Affected,
  run: () => Promise<T>,
): Promise<T> {
  const queue = queueOf(queryClient, accountId);
  const ids = affected === "all" ? affected : new Set(affected);
  const earlier = queue.running
    .filter((other) => overlap(other.ids, ids))
    .map((other) => other.done);
  queue.made += 1;
  const result = Promise.all(earlier).then(run);
  const entry: Running = {
    ids,
    done: result.then(
      () => undefined,
      () => undefined,
    ),
  };
  queue.running = [...queue.running, entry];
  void entry.done.then(() => {
    queue.made += 1;
    queue.running = queue.running.filter((other) => other !== entry);
  });
  return result;
}

/**
 * How many changes of the account started or finished so far: if the number
 * moved while something was read from the server, what was read may be from
 * before a change.
 */
export function changesMade(
  queryClient: QueryClient,
  accountId: AccountId,
): number {
  return queueOf(queryClient, accountId).made;
}
