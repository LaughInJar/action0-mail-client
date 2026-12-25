import {
  keepPreviousData,
  skipToken,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { useAccountRegistry } from "../accounts/context";
import type { AccountRegistry } from "../accounts/AccountRegistry";
import { draftInputOf, type ComposerContent } from "../compose/session";
import type { Draft, OutgoingAttachment, SentDraft } from "../core/compose";
import { earliestSendAt, type Schedule } from "../core/schedule";
import { isMailError, MailError } from "../core/errors";
import type { AccountId, DraftId, MessageId } from "../core/ids";
import type { EmailAddress, Mailbox, Message, Sender } from "../core/model";
import type { MailProvider } from "../core/provider";
import { foldText } from "../lib/text";
import { useReadyHandle } from "./hooks";
import { queryKeys } from "./keys";
import { fetchCatchAll, fetchSenders } from "./senders";
import type { MessageListData } from "./optimistic";

/** A saved draft: its id and its message's current id. */
export interface SavedDraft {
  readonly id: DraftId;
  readonly messageId: MessageId;
}

/**
 * Saves, sends and discards drafts for composers. Calls for the same
 * composer (`key`) run one after another, and later calls reuse the draft
 * that an earlier one created, so a composer never ends up with two drafts,
 * even when it closes or sends while a save is still running.
 */
export interface DraftSync {
  readonly save: (
    key: number,
    accountId: AccountId,
    content: ComposerContent,
    draftId: DraftId | undefined,
  ) => Promise<SavedDraft>;
  /** Saves the final content if needed and sends it. */
  readonly send: (
    key: number,
    accountId: AccountId,
    content: ComposerContent,
    draftId: DraftId | undefined,
  ) => Promise<SentDraft>;
  /**
   * Saves the final content and schedules it (Send later). Resolves with
   * the scheduled message's id.
   */
  readonly schedule: (
    key: number,
    accountId: AccountId,
    content: ComposerContent,
    draftId: DraftId | undefined,
    schedule: Schedule,
  ) => Promise<MessageId>;
  /** Takes a scheduled mail back: an ordinary draft again. */
  readonly unschedule: (
    accountId: AccountId,
    messageId: MessageId,
  ) => Promise<SavedDraft>;
  /**
   * Schedules a scheduled mail for another time than `was`; resolves with
   * its new id. If that fails, it still goes out at the old time, unless
   * the error's reason is `notScheduled`: then it's the ordinary draft that
   * the error names ({@link MailError.draft}).
   */
  readonly reschedule: (
    accountId: AccountId,
    messageId: MessageId,
    schedule: Schedule,
    was: Schedule,
  ) => Promise<MessageId>;
  /** Schedules a saved draft (undoing Cancel send); resolves with the scheduled message's id. */
  readonly scheduleSaved: (
    accountId: AccountId,
    draftId: DraftId,
    schedule: Schedule,
  ) => Promise<MessageId>;
  /**
   * A scheduled mail's draft, to edit or send it: where the server holds
   * it, it's taken off the queue into Drafts first.
   */
  readonly scheduledDraft: (
    accountId: AccountId,
    messageId: MessageId,
  ) => Promise<Draft>;
  /**
   * Sends a scheduled mail that waits in Drafts (it's due). Resolves
   * `undefined` if it didn't: while `skip` says its draft is busy (open in
   * the composer), or if another action0 (another tab, say) sent or changed
   * it. If it fails, the mail is still scheduled, unless it may have gone
   * out (`sendUnconfirmed`).
   */
  readonly sendScheduled: (
    accountId: AccountId,
    messageId: MessageId,
    skip?: (draftId: DraftId) => boolean,
  ) => Promise<SentDraft | undefined>;
  /** Deletes the composer's draft, if it has one. */
  readonly discard: (
    key: number,
    accountId: AccountId,
    draftId: DraftId | undefined,
  ) => Promise<void>;
  /** The draft behind a message in the drafts mailbox. */
  readonly draftOf: (
    accountId: AccountId,
    messageId: MessageId,
  ) => Promise<Draft>;
  readonly getDraft: (accountId: AccountId, id: DraftId) => Promise<Draft>;
  /** A complete message, from the cache or the provider. */
  readonly getMessage: (
    accountId: AccountId,
    id: MessageId,
  ) => Promise<Message>;
  /** The addresses the account sends from, with signatures ([] if none). */
  readonly senders: (accountId: AccountId) => Promise<readonly Sender[]>;
  /** Catch-all domains; `undefined` if the account's addresses aren't managed in action0. */
  readonly catchAll: (
    accountId: AccountId,
  ) => Promise<readonly string[] | undefined>;
  /** The parts with their bytes loaded (kept in memory while composing). */
  readonly loadParts: (
    accountId: AccountId,
    parts: readonly OutgoingAttachment[],
  ) => Promise<OutgoingAttachment[]>;
}

const instances = new WeakMap<QueryClient, DraftSync>();

/** The app's {@link DraftSync}. */
export function useDraftSync(): DraftSync {
  const queryClient = useQueryClient();
  const registry = useAccountRegistry();
  return useMemo(() => {
    let sync = instances.get(queryClient);
    if (!sync) {
      sync = createDraftSync(queryClient, registry);
      instances.set(queryClient, sync);
    }
    return sync;
  }, [queryClient, registry]);
}

/** Creates a {@link DraftSync}; see {@link useDraftSync}. */
export function createDraftSync(
  queryClient: QueryClient,
  registry: AccountRegistry,
): DraftSync {
  const chains = new Map<number, Promise<unknown>>();
  /** The draft each composer saved last. */
  const saved = new Map<number, SavedDraft>();

  /** Runs `task` after everything queued for `key` before it. */
  const queue = <T>(key: number, task: () => Promise<T>): Promise<T> => {
    const previous = chains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    chains.set(key, next);
    const done = () => {
      if (chains.get(key) === next) chains.delete(key);
    };
    next.then(done, done);
    return next;
  };

  const providerOf = (accountId: AccountId): MailProvider => {
    const provider = registry.get(accountId)?.provider;
    if (!provider)
      throw new MailError(
        "auth-required",
        "This account is no longer connected.",
        { reason: "notConnected" },
      );
    return provider;
  };

  const bytesOf = (accountId: AccountId, part: OutgoingAttachment) => {
    if (!part.source)
      throw new MailError("provider", `No content for "${part.filename}".`, {
        reason: "noContent",
        params: { name: part.filename },
      });
    return providerOf(accountId).getAttachment(
      part.source.messageId,
      part.source.attachmentId,
    );
  };

  const loadParts = (
    accountId: AccountId,
    parts: readonly OutgoingAttachment[],
  ) =>
    Promise.all(
      parts.map(async (part) =>
        part.content
          ? part
          : {
              ...part,
              content: await bytesOf(accountId, part),
            },
      ),
    );

  /** The content ready to upload: attachment bytes loaded first (a draft's own parts vanish when it's replaced). */
  const prepared = async (accountId: AccountId, content: ComposerContent) => ({
    ...content,
    attachments: await loadParts(accountId, content.attachments),
  });

  const mailboxOf = (accountId: AccountId, role: "drafts" | "scheduled") =>
    queryClient
      .getQueryData<readonly Mailbox[]>(queryKeys.mailboxes(accountId))
      ?.find((mailbox) => mailbox.role === role);

  const refresh = (accountId: AccountId, everything: boolean) => {
    const draftsMailbox = mailboxOf(accountId, "drafts");
    void queryClient.invalidateQueries({
      queryKey:
        everything || !draftsMailbox
          ? [...queryKeys.account(accountId), "messages"]
          : queryKeys.messages(accountId, draftsMailbox.id),
    });
    // The draft may be a scheduled one, or not be any more. (Asked only if
    // there is scheduled mail: this runs with every save.)
    const scheduled = mailboxOf(accountId, "scheduled");
    if (scheduled && !everything)
      void queryClient.invalidateQueries({
        queryKey: queryKeys.messages(accountId, scheduled.id),
        predicate: ({ state }) =>
          (state.data as MessageListData | undefined)?.pages.some(
            (page) => page.items.length > 0,
          ) ?? false,
      });
    // Drafts and replies show inside their conversations: the open one
    // reloads; lists only after sending (each would reload 50 of them).
    void queryClient.invalidateQueries({
      queryKey: [...queryKeys.account(accountId), "thread"],
    });
    void queryClient.invalidateQueries({
      queryKey: [...queryKeys.account(accountId), "threads"],
      refetchType: everything ? "active" : "none",
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.mailboxes(accountId),
    });
  };

  /**
   * The draft a composer works on: the one it saved last (a draft's id can
   * change with every save, as IMAP's do), else the one it was opened with.
   */
  const currentDraft = (key: number, openedWith: DraftId | undefined) =>
    saved.get(key)?.id ?? openedWith;

  /**
   * Remembers the draft a save made, also if the save then failed (a file's
   * upload, say): the next one goes on with it instead of making another.
   */
  const remembered = async (
    key: number,
    save: Promise<SavedDraft>,
  ): Promise<SavedDraft> => {
    try {
      const result = await save;
      saved.set(key, result);
      return result;
    } catch (error) {
      if (isMailError(error) && error.draft) saved.set(key, error.draft);
      throw error;
    }
  };

  /**
   * The draft to send or schedule. A new one is remembered right away, so
   * that trying again after a failure doesn't make another.
   */
  const ensureDraft = async (
    key: number,
    provider: MailProvider,
    content: ComposerContent,
    openedWith: DraftId | undefined,
  ): Promise<DraftId> => {
    const id = currentDraft(key, openedWith);
    if (id !== undefined) return id;
    return (await remembered(key, provider.saveDraft(draftInputOf(content))))
      .id;
  };

  /** Takes a draft's old message out of cached lists right away. */
  const dropRow = (accountId: AccountId, messageId: MessageId) => {
    queryClient.setQueriesData<MessageListData>(
      { queryKey: [...queryKeys.account(accountId), "messages"] },
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => item.id !== messageId),
          })),
        },
    );
  };

  /** The draft a message is; rejects if it's gone. */
  const draftIdFor = async (
    provider: MailProvider,
    messageId: MessageId,
  ): Promise<DraftId> => {
    const id = await provider.draftIdOf(messageId);
    if (id === undefined)
      throw new MailError("not-found", "This draft no longer exists.", {
        reason: "draftGone",
      });
    return id;
  };

  /** A scheduled mail's draft, taken off the server's queue if it's held there. */
  const scheduledDraft = async (
    accountId: AccountId,
    messageId: MessageId,
  ): Promise<Draft> => {
    const provider = providerOf(accountId);
    if (provider.capabilities.scheduling === "held") {
      const { id } = await provider.unscheduleDraft(messageId);
      dropRow(accountId, messageId);
      refresh(accountId, false);
      return provider.getDraft(id);
    }
    return provider.getDraft(await draftIdFor(provider, messageId));
  };

  /** Schedules a draft that's saved already. */
  const scheduleSaved = async (
    accountId: AccountId,
    draftId: DraftId,
    schedule: Schedule,
  ): Promise<MessageId> => {
    const provider = providerOf(accountId);
    const draft = await provider.getDraft(draftId);
    const { messageId } = await provider.scheduleDraft(
      {
        ...draft,
        attachments: await loadParts(accountId, draft.attachments),
      },
      schedule,
    );
    dropRow(accountId, draft.messageId);
    refresh(accountId, true);
    return messageId;
  };

  const getMessage = (accountId: AccountId, id: MessageId) =>
    queryClient.query({
      queryKey: queryKeys.message(accountId, id),
      queryFn: ({ signal }) => providerOf(accountId).getMessage(id, signal),
      staleTime: 5 * 60_000,
    });

  return {
    save: (key, accountId, content, draftId) =>
      queue(key, async () => {
        const id = currentDraft(key, draftId);
        const ready = await prepared(accountId, content);
        const result = await remembered(
          key,
          providerOf(accountId).saveDraft(draftInputOf(ready, id)),
        );
        refresh(accountId, false);
        return result;
      }),

    send: (key, accountId, content, draftId) =>
      queue(key, async () => {
        const provider = providerOf(accountId);
        const ready = await prepared(accountId, content);
        const id = await ensureDraft(key, provider, ready, draftId);
        const previous = saved.get(key);
        // Sent because the user said so, not because it's due.
        const { schedule: _schedule, ...input } = draftInputOf(ready, id);
        const sent = await provider.sendDraft({ ...input, id });
        saved.delete(key);
        if (previous) dropRow(accountId, previous.messageId);
        refresh(accountId, true);
        return sent;
      }),

    schedule: (key, accountId, content, draftId, schedule) =>
      queue(key, async () => {
        const provider = providerOf(accountId);
        const ready = await prepared(accountId, content);
        const id = await ensureDraft(key, provider, ready, draftId);
        const previous = saved.get(key);
        const { messageId } = await provider.scheduleDraft(
          { ...draftInputOf(ready, id), id },
          schedule,
        );
        saved.delete(key);
        if (previous) dropRow(accountId, previous.messageId);
        refresh(accountId, true);
        return messageId;
      }),

    unschedule: async (accountId, messageId) => {
      const result = await providerOf(accountId).unscheduleDraft(messageId);
      dropRow(accountId, messageId);
      refresh(accountId, true);
      return result;
    },

    reschedule: async (accountId, messageId, schedule, was) => {
      const provider = providerOf(accountId);
      if (provider.capabilities.scheduling !== "held")
        return scheduleSaved(
          accountId,
          await draftIdFor(provider, messageId),
          schedule,
        );
      const draft = await provider.unscheduleDraft(messageId);
      dropRow(accountId, messageId);
      try {
        return await scheduleSaved(accountId, draft.id, schedule);
      } catch (error) {
        // The server doesn't hold it any more: whatever happens now, the
        // mail mustn't miss its time unnoticed.
        const left = await provider
          .draftIdOf(draft.messageId)
          .catch(() => draft.id);
        // Not a draft: the server took it, only its answer got lost.
        if (left === undefined) return draft.messageId;
        const restored =
          was.sendAt.getTime() >= earliestSendAt(Date.now()) &&
          (await scheduleSaved(accountId, draft.id, was).then(
            () => true,
            () => false,
          ));
        if (restored) throw error;
        throw new MailError("provider", "The mail isn't scheduled any more.", {
          cause: error,
          reason: "notScheduled",
          draft,
        });
      } finally {
        refresh(accountId, true);
      }
    },

    scheduleSaved,

    scheduledDraft: (accountId, messageId) =>
      scheduledDraft(accountId, messageId),

    sendScheduled: async (accountId, messageId, skip) => {
      const provider = providerOf(accountId);
      const id = await provider.draftIdOf(messageId);
      if (id === undefined)
        // Sent or deleted meanwhile (by another action0, say).
        return undefined;
      if (skip?.(id)) return undefined;
      let sent: SentDraft;
      try {
        const draft = await provider.getDraft(id);
        // Changed meanwhile (saved again): that version decides.
        if (draft.messageId !== messageId || !draft.schedule) return undefined;
        sent = await provider.sendDraft({
          ...draft,
          attachments: await loadParts(accountId, draft.attachments),
        });
      } catch (error) {
        const left = await provider.draftIdOf(messageId).catch(() => id);
        if (left === undefined) {
          // The draft is gone: another tab sent it, or this one did and
          // only the answer got lost.
          dropRow(accountId, messageId);
          refresh(accountId, true);
          return undefined;
        }
        if (isMailError(error) && error.reason === "sendUnconfirmed") {
          // It may be out: no action0 may send it again on its own.
          await provider.unscheduleDraft(messageId).catch(() => undefined);
          dropRow(accountId, messageId);
          refresh(accountId, true);
        }
        throw error;
      }
      // Left in Drafts it would still be due, and go out a second time.
      if (sent.copyFailed !== undefined)
        await provider.deleteDraft(id).catch(() => undefined);
      dropRow(accountId, messageId);
      refresh(accountId, true);
      return sent;
    },

    discard: (key, accountId, draftId) =>
      queue(key, async () => {
        const id = currentDraft(key, draftId);
        const previous = saved.get(key);
        saved.delete(key);
        if (previous) dropRow(accountId, previous.messageId);
        if (id === undefined) return;
        await providerOf(accountId).deleteDraft(id);
        refresh(accountId, false);
      }),

    draftOf: async (accountId, messageId) => {
      const provider = providerOf(accountId);
      const id = await provider.draftIdOf(messageId);
      if (id === undefined)
        throw new MailError("not-found", "This draft no longer exists.", {
          reason: "draftGone",
        });
      return provider.getDraft(id);
    },

    getDraft: (accountId, id) => providerOf(accountId).getDraft(id),
    getMessage,
    senders: (accountId) => fetchSenders(queryClient, registry, accountId),
    catchAll: (accountId) => fetchCatchAll(queryClient, registry, accountId),
    loadParts,
  };
}

/** Result of {@link useAddressSuggestions}. */
export interface AddressSuggestions {
  readonly suggestions: readonly EmailAddress[];
  /** They're still those of an earlier text; the ones for this one are loading. */
  readonly stale: boolean;
  /** Why suggestions come from recent mail instead of the contacts. */
  readonly notice?: MailError;
}

const MAX_SUGGESTIONS = 8;

/**
 * Addresses matching `text`: from the account's contacts when the provider
 * has them, otherwise (or if they're unavailable) from recent mail; with
 * `recentToo`, the contacts first and then people from recent mail who
 * aren't among them. Memory only; never persisted.
 */
export function useAddressSuggestions(
  accountId: AccountId | undefined,
  text: string,
): AddressSuggestions {
  const handle = useReadyHandle(accountId);
  const query = text.trim();
  const provider = handle?.provider;
  const contacts = useQuery({
    queryKey: [
      ...queryKeys.account(handle?.account.id ?? ("" as AccountId)),
      "contacts",
      foldText(query),
    ],
    queryFn:
      provider?.capabilities.contacts && query
        ? ({ signal }) => provider.searchContacts(query, signal)
        : skipToken,
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    retry: (count, error) => !isMailError(error, "unavailable") && count < 1,
    placeholderData: keepPreviousData,
  });

  const recentToo = provider?.capabilities.recentToo === true;
  const fallback =
    provider !== undefined &&
    (!provider.capabilities.contacts || contacts.isError || recentToo);
  const recent = useQuery({
    queryKey: [
      ...queryKeys.account(handle?.account.id ?? ("" as AccountId)),
      "recent-addresses",
    ],
    queryFn:
      provider && fallback
        ? ({ signal }) => recentCorrespondents(provider, signal)
        : skipToken,
    staleTime: 10 * 60_000,
  });

  return useMemo(() => {
    if (!query) return { suggestions: [], stale: false };
    const stale = contacts.isPlaceholderData;
    const needle = foldText(query);
    const fromRecent = (recent.data ?? []).filter((address) =>
      foldText(`${address.name ?? ""} ${address.address}`).includes(needle),
    );
    if (recentToo) {
      const fromContacts = contacts.data ?? [];
      const known = new Set(
        fromContacts.map((address) => address.address.toLowerCase()),
      );
      return {
        suggestions: [
          ...fromContacts,
          ...fromRecent.filter(
            (address) => !known.has(address.address.toLowerCase()),
          ),
        ].slice(0, MAX_SUGGESTIONS),
        stale,
      };
    }
    const notice =
      contacts.isError && isMailError(contacts.error, "unavailable")
        ? contacts.error
        : undefined;
    if (!fallback)
      return {
        suggestions: (contacts.data ?? []).slice(0, MAX_SUGGESTIONS),
        stale,
      };
    return {
      suggestions: fromRecent.slice(0, MAX_SUGGESTIONS),
      stale: false,
      ...(notice ? { notice } : {}),
    };
  }, [
    query,
    fallback,
    recentToo,
    contacts.data,
    contacts.isPlaceholderData,
    contacts.isError,
    contacts.error,
    recent.data,
  ]);
}

/**
 * People from recent mail, most frequent first: recipients of the newest
 * sent mail count fully, senders of the newest incoming mail half.
 */
async function recentCorrespondents(
  provider: MailProvider,
  signal: AbortSignal,
): Promise<EmailAddress[]> {
  const mailboxes = await provider.listMailboxes(signal);
  const role = (name: Mailbox["role"]) =>
    mailboxes.find((mailbox) => mailbox.role === name)?.id;
  const [sent, inbox] = [role("sent"), role("inbox")];
  const list = (mailboxId: Mailbox["id"] | undefined) =>
    mailboxId === undefined
      ? Promise.resolve([])
      : provider
          .listMessages({ mailboxId, limit: 100 }, signal)
          .then((page) => page.items);
  const [sentItems, inboxItems] = await Promise.all([list(sent), list(inbox)]);

  const scores = new Map<string, { address: EmailAddress; score: number }>();
  const add = (address: EmailAddress, score: number) => {
    const key = address.address.toLowerCase();
    const entry = scores.get(key);
    if (entry) {
      entry.score += score;
      if (!entry.address.name && address.name) entry.address = address;
    } else {
      scores.set(key, { address, score });
    }
  };
  for (const message of sentItems) for (const to of message.to) add(to, 1);
  for (const message of inboxItems) if (message.from) add(message.from, 0.5);
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.address);
}
