import {
  QueryClientProvider,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { AccountRegistry } from "../accounts/AccountRegistry";
import { AccountRegistryContext } from "../accounts/context";
import { asMessageId, asThreadId, type MailboxId } from "../core/ids";
import type { Mailbox, Message, Thread } from "../core/model";
import { createDemoData, DEMO_MAILBOX } from "../providers/fake/demoData";
import type { FakeMailProvider } from "../providers/fake/FakeMailProvider";
import { createDemoModule, DEMO_ACCOUNT } from "../providers/fake/module";
import { queryKeys } from "./keys";
import { useMailboxActions } from "./mailboxActions";
import { useApplyIntent, useMarkAllRead } from "./mutations";
import type { MessageListData, ThreadListData } from "./optimistic";
import { createQueryClient } from "./queryClient";
import { pauseReloads } from "./reloads";

const ACCOUNT = DEMO_ACCOUNT.id;
const WELCOME = asMessageId("welcome");
const LOGO = asMessageId("inline-image");

/** Something that's done when the test says so. */
function held<T = void>() {
  let settle: { resolve: (value: T) => void; reject: (error: Error) => void } =
    { resolve: () => undefined, reject: () => undefined };
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
}

/** The demo account with its Inbox (messages and conversations) in the cache. */
async function setup() {
  const data = createDemoData(Date.parse("2026-10-18T12:00:00Z"));
  const registry = new AccountRegistry({
    modules: [createDemoModule({ latencyMs: 0, data: () => data })],
    storage: undefined,
  });
  await registry.add("demo");
  const provider = registry.get(ACCOUNT)?.provider as FakeMailProvider;
  const queryClient = createQueryClient();
  queryClient.setQueryData(
    queryKeys.mailboxes(ACCOUNT),
    await provider.listMailboxes(),
  );
  const inbox = { mailboxId: DEMO_MAILBOX.inbox, order: "newest" } as const;
  queryClient.setQueryData<MessageListData>(
    queryKeys.messageList(ACCOUNT, inbox),
    {
      pages: [await provider.listMessages({ ...inbox, limit: 100 })],
      pageParams: [undefined],
    },
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AccountRegistryContext value={registry}>
        {children}
      </AccountRegistryContext>
    </QueryClientProvider>
  );
  const row = (id: string) =>
    queryClient
      .getQueryData<MessageListData>(queryKeys.messageList(ACCOUNT, inbox))
      ?.pages.flatMap((page) => page.items)
      .find((item) => item.id === asMessageId(id));
  const mailbox = (id: MailboxId) =>
    queryClient
      .getQueryData<readonly Mailbox[]>(queryKeys.mailboxes(ACCOUNT))
      ?.find((candidate) => candidate.id === id);
  return { provider, queryClient, wrapper, row, mailbox, inbox };
}

describe("changes of the same mail", () => {
  it("reach the provider in the order they were made", async () => {
    const { provider, wrapper, row } = await setup();
    const slow = held();
    const calls: string[] = [];
    const archive = provider.archive.bind(provider);
    vi.spyOn(provider, "archive").mockImplementation(async (ids) => {
      calls.push("archive");
      await slow.promise;
      calls.push("archived");
      return archive(ids);
    });
    const unarchive = provider.unarchive.bind(provider);
    vi.spyOn(provider, "unarchive").mockImplementation((ids) => {
      calls.push("unarchive");
      return unarchive(ids);
    });
    const star = vi.spyOn(provider, "setFlags");
    const { result } = renderHook(() => useApplyIntent(), { wrapper });

    // `a`, and at once `z`.
    const done = [
      result.current.mutateAsync({
        accountId: ACCOUNT,
        intent: { kind: "archive", ids: [WELCOME] },
      }),
    ];
    await waitFor(() => {
      expect(row("welcome")).toBeUndefined();
    });
    const known = await provider.getMessage(WELCOME);
    done.push(
      result.current.mutateAsync({
        accountId: ACCOUNT,
        intent: { kind: "unarchive", ids: [WELCOME] },
        known: [{ ...known, mailboxIds: [] }],
      }),
      // Another message doesn't wait.
      result.current.mutateAsync({
        accountId: ACCOUNT,
        intent: { kind: "set-flags", ids: [LOGO], flags: { flagged: true } },
      }),
    );
    await waitFor(() => {
      expect(star).toHaveBeenCalled();
    });
    expect(calls).toEqual(["archive"]);
    slow.resolve();
    await act(() => Promise.all(done));
    expect(calls).toEqual(["archive", "archived", "unarchive"]);
    expect((await provider.getMessage(WELCOME)).mailboxIds).toContain(
      DEMO_MAILBOX.inbox,
    );
  });
});

describe("a change that fails", () => {
  it("takes back what it did, and nothing else", async () => {
    const { provider, queryClient, wrapper, row, inbox, mailbox } =
      await setup();
    const slow = held<never>();
    const archive = provider.archive.bind(provider);
    vi.spyOn(provider, "archive").mockImplementation((ids) =>
      ids.includes(WELCOME) ? slow.promise : archive(ids),
    );
    const total = mailbox(DEMO_MAILBOX.inbox)?.counts?.total ?? 0;
    const { result } = renderHook(() => useApplyIntent(), { wrapper });
    const failing = result.current.mutateAsync({
      accountId: ACCOUNT,
      intent: { kind: "archive", ids: [WELCOME] },
    });
    failing.catch(() => undefined);
    await act(() =>
      result.current.mutateAsync({
        accountId: ACCOUNT,
        intent: { kind: "archive", ids: [LOGO] },
      }),
    );
    // New mail that came in meanwhile.
    const arrived = await provider.getMessage(LOGO);
    queryClient.setQueryData<MessageListData>(
      queryKeys.messageList(ACCOUNT, inbox),
      (list) =>
        list && {
          ...list,
          pages: list.pages.map((page) => ({
            ...page,
            items: [{ ...arrived, id: asMessageId("arrived") }, ...page.items],
          })),
        },
    );
    vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    slow.reject(new Error("no"));
    await act(() => failing.catch(() => undefined));
    expect(row("welcome")).toBeDefined();
    expect(row(LOGO)).toBeUndefined();
    expect(row("arrived")).toBeDefined();
    expect(mailbox(DEMO_MAILBOX.inbox)?.counts?.total).toBe(total - 1);
  });

  it("keeps later changes of the same mail when marking all read fails", async () => {
    const { provider, queryClient, wrapper, row } = await setup();
    const unread = () =>
      queryClient
        .getQueriesData<MessageListData>({
          queryKey: queryKeys.messages(ACCOUNT, DEMO_MAILBOX.inbox),
        })
        .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? [])
        .filter((item) => !item.flags.seen)
        .map((item) => item.id);
    const before = unread();
    expect(before.length).toBeGreaterThan(1);
    const first = before[0]!;
    const slow = held<never>();
    vi.spyOn(provider, "markAllRead").mockReturnValue(slow.promise);
    const { result } = renderHook(
      () => ({ all: useMarkAllRead(), apply: useApplyIntent() }),
      { wrapper },
    );
    const failing = result.current.all.mutateAsync({
      accountId: ACCOUNT,
      mailboxId: DEMO_MAILBOX.inbox,
    });
    failing.catch(() => undefined);
    await waitFor(() => {
      expect(unread()).toEqual([]);
    });
    const starring = result.current.apply.mutateAsync({
      accountId: ACCOUNT,
      intent: { kind: "set-flags", ids: [first], flags: { flagged: true } },
    });
    await waitFor(() => {
      expect(row(first)?.flags.flagged).toBe(true);
    });
    slow.reject(new Error("no"));
    await act(() => failing.catch(() => undefined));
    await waitFor(() => {
      expect(unread()).toEqual(before);
    });
    expect(row(first)?.flags.flagged).toBe(true);
    await act(() => starring);
  });
});

describe("lists that load while something changes", () => {
  it("finish their first load, and load again after the change", async () => {
    const { provider, queryClient, wrapper } = await setup();
    const work = { mailboxId: DEMO_MAILBOX.work, order: "newest" } as const;
    const first = held<MessageListData>();
    const queryFn = vi
      .fn<() => Promise<MessageListData>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ pages: [{ items: [] }], pageParams: [undefined] });
    const queryKey: QueryKey = queryKeys.messageList(ACCOUNT, work);
    const observer = new QueryObserver<MessageListData>(queryClient, {
      queryKey,
      queryFn,
    });
    const stop = observer.subscribe(() => undefined);
    const slow = held();
    const archive = vi
      .spyOn(provider, "archive")
      .mockImplementation(async () => {
        await slow.promise;
        return {};
      });
    const { result } = renderHook(() => useApplyIntent(), { wrapper });
    const archiving = result.current.mutateAsync({
      accountId: ACCOUNT,
      intent: { kind: "archive", ids: [WELCOME] },
    });
    await waitFor(() => {
      expect(archive).toHaveBeenCalled();
    });
    expect(observer.getCurrentResult().fetchStatus).toBe("fetching");
    first.resolve({ pages: [{ items: [] }], pageParams: [undefined] });
    await waitFor(() => {
      expect(observer.getCurrentResult().status).toBe("success");
    });
    expect(queryFn).toHaveBeenCalledTimes(1);
    slow.resolve();
    await act(() => archiving);
    // What it loaded may be from before the change.
    await waitFor(() => {
      expect(queryFn).toHaveBeenCalledTimes(2);
    });
    stop();
  });

  it("are stopped if they'd bring the state from before back, and load again", async () => {
    const queryClient = createQueryClient();
    const reload = held<string>();
    const queryFn = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(reload.promise)
      .mockResolvedValue("after");
    queryClient.setQueryData(["list"], "before");
    const observer = new QueryObserver(queryClient, {
      queryKey: ["list"],
      queryFn,
      staleTime: 0,
    });
    const stop = observer.subscribe(() => undefined);
    expect(queryClient.getQueryState(["list"])?.fetchStatus).toBe("fetching");
    const resume = await pauseReloads(queryClient, ["list"]);
    queryClient.setQueryData(["list"], "changed");
    reload.resolve("before");
    await Promise.resolve();
    expect(queryClient.getQueryData(["list"])).toBe("changed");
    resume();
    await waitFor(() => {
      expect(queryClient.getQueryData(["list"])).toBe("after");
    });
    stop();
  });
});

describe("deleting a label", () => {
  it("takes it off conversations and open threads too", async () => {
    const { provider, queryClient, wrapper } = await setup();
    const { items } = await provider.listThreads({
      mailboxId: DEMO_MAILBOX.work,
      limit: 100,
    });
    const listKey = queryKeys.threadList(ACCOUNT, {
      mailboxId: DEMO_MAILBOX.inbox,
      order: "newest",
    });
    queryClient.setQueryData<ThreadListData>(listKey, {
      pages: [{ items }],
      pageParams: [undefined],
    });
    const threadId = asThreadId(items[0]?.id ?? "");
    const threadKey = queryKeys.thread(ACCOUNT, threadId);
    queryClient.setQueryData<Thread>(
      threadKey,
      await provider.getThread(threadId),
    );
    const labelled = () => ({
      list: queryClient
        .getQueryData<ThreadListData>(listKey)
        ?.pages.flatMap((page) => page.items)
        .flatMap((thread) => thread.messages)
        .filter((message) => message.mailboxIds.includes(DEMO_MAILBOX.work))
        .length,
      open: queryClient
        .getQueryData<Thread>(threadKey)
        ?.messages.filter((message: Message) =>
          message.mailboxIds.includes(DEMO_MAILBOX.work),
        ).length,
    });
    expect(labelled().list).toBeGreaterThan(0);
    expect(labelled().open).toBeGreaterThan(0);
    const { result } = renderHook(() => useMailboxActions(), { wrapper });
    vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const before = labelled();

    // Refused: it's back everywhere it was.
    provider.failWrites = true;
    await act(() =>
      result.current.remove(ACCOUNT, DEMO_MAILBOX.work).catch(() => undefined),
    );
    expect(labelled()).toEqual(before);
    provider.failWrites = false;
    await act(() => result.current.remove(ACCOUNT, DEMO_MAILBOX.work));
    expect(labelled()).toEqual({ list: 0, open: 0 });
  });
});
