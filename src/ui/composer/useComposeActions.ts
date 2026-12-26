import { useMemo } from "react";
import { useAccountRegistry, useAccounts } from "../../accounts/context";
import { splitQuote, forwardQuote, replyQuote } from "../../compose/quote";
import { splitSignature } from "../../compose/signature";
import { textToHtml } from "../../compose/html";
import {
  attachmentFromFile,
  mailHtmlToEditor,
  sendingAs,
  sentBytes,
  type SendingAs,
} from "../../compose/session";
import { megabytes } from "../common/files";
import {
  defaultSender,
  draftAttachments,
  forwardSubject,
  replyFrom,
  replyRecipients,
  replySubject,
  threadingFor,
  type ReplyMode,
} from "../../core/compose";
import type { Draft } from "../../core/compose";
import { parseMailto } from "../../core/mailto";
import type { AccountId, DraftId, MessageRef } from "../../core/ids";
import type { EmailAddress, Message, Sender } from "../../core/model";
import { useDraftSync, type DraftSync } from "../../data/drafts";
import { useRoute, useRouter, useUi, useUiStore } from "../../state/context";
import type { Route } from "../../state/router";
import type {
  ComposerInit,
  ComposerSession,
  UiStore,
} from "../../state/uiStore";
import { errorMessage } from "../common/errorMessage";
import { formatSendAt } from "../common/format";
import { deviceIdOf } from "../../state/device";
import { useT, type I18n } from "../../i18n/context";

/** Starting, saving, sending and discarding mails. */
export interface ComposeActions {
  /** Whether a new mail can be written (see {@link compose}). */
  readonly canCompose: boolean;
  /** Whether mail can be written from an account (replies, drafts). */
  readonly canWriteFrom: (accountId: AccountId) => boolean;
  /**
   * A new mail (or focuses the open composer): from the current account,
   * or in All inboxes from the account the last mail went out from.
   */
  readonly compose: () => void;
  /**
   * A new mail filled in from a `mailto:` link (from the system, the tray
   * or a mail), from the account the last mail went out from; "" is an
   * empty one (like {@link compose}).
   */
  readonly composeFrom: (mailto: string) => void;
  /**
   * A new mail to these people, from `accountId` if it can send (a
   * contact's account), else from the account the last mail went out from.
   * Without people it's an empty one (like {@link compose}).
   */
  readonly composeTo: (
    accountId: AccountId | undefined,
    to: readonly EmailAddress[],
  ) => void;
  /** Answers a message, from its account. */
  /** Answers a message; `ai` opens the composer with its AI field (Reply with AI). */
  readonly reply: (
    message: MessageRef,
    mode: ReplyMode,
    options?: { readonly ai?: boolean },
  ) => void;
  readonly forward: (message: MessageRef) => void;
  /** Continues a draft (a message in the drafts mailbox). */
  readonly editDraft: (message: MessageRef) => void;
  /** Continues a draft of an account by its id (e.g. after a reload). */
  readonly resumeDraft: (accountId: AccountId, draftId: DraftId) => void;
  /**
   * Closes the composer; unsaved changes are saved. Not if the mail's send
   * time came while it was being edited: the composer then asks what
   * happens to it. Returns whether it closed.
   */
  readonly close: () => boolean;
  /** Closes the composer without asking: the mail stays in Drafts. */
  readonly keepAsDraft: () => void;
  /** Deletes the draft and closes the composer (undoable). */
  readonly discard: () => void;
  /** Queues the mail for sending after the undo-send period (a setting). */
  readonly send: () => void;
  /**
   * Takes a queued mail back into the composer (by default the newest that
   * waits out its undo period); one that's being sent stays.
   */
  readonly undoSend: (id?: number) => void;
  /** Sends a queued mail right away (also one that couldn't be sent). */
  readonly sendNow: (id: number) => void;
  /**
   * Schedules the composer's mail for `sendAt` (Send later) and closes the
   * composer; the toast's Undo brings it back.
   */
  readonly sendLater: (sendAt: Date) => void;
  /** Opens a scheduled mail in the composer (it stays scheduled). */
  readonly editScheduled: (message: MessageRef, sendAt: string) => void;
  /**
   * Sends a scheduled mail now, after the undo-send wait (Undo opens it in
   * the composer, still scheduled).
   */
  readonly sendScheduledNow: (message: MessageRef, sendAt: string) => void;
  /** Brings a discarded draft back into the composer. */
  readonly restoreDraft: (session: ComposerSession) => void;
  /**
   * Attaches files to the open composer, or starts a new mail with them
   * (dropped on the app). Refuses, with a message, if they don't fit.
   */
  readonly attachFiles: (files: readonly File[]) => void;
}

/**
 * Saves the session if it has unsaved changes. Runs in the background (it
 * outlives the composer), reporting the result to the store.
 */
export function saveSession(
  store: UiStore,
  sync: DraftSync,
  session: ComposerSession,
  t: I18n,
): Promise<void> {
  if (session.revision <= session.savedRevision) return Promise.resolve();
  const { key, revision, accountId } = session;
  store.getState().markComposerSaving(key);
  return sync.save(key, accountId, session, session.draftId).then(
    ({ id }) => {
      store
        .getState()
        .markComposerSaved(key, accountId, { revision, draftId: id });
    },
    (error: unknown) => {
      const message = errorMessage(error, t);
      store.getState().markComposerSaved(key, accountId, { error: message });
      if (store.getState().composer?.key !== key)
        store.getState().showToast({
          message: t.composer.couldntSave(message),
          tone: "error",
        });
    },
  );
}

/**
 * Sends a queued mail now (when its undo period ends, on "Send now" or
 * "Try again"). It stays in the queue until it went out: if it can't be
 * sent, the queue bar says why and keeps offering it. Resolves with whether
 * it went out.
 */
export async function sendQueued(
  store: UiStore,
  sync: DraftSync,
  id: number,
  t: I18n,
): Promise<boolean> {
  const { pendingSends, markPendingSend, takePendingSend, showToast } =
    store.getState();
  const pending = pendingSends.find((p) => p.id === id);
  if (!pending || pending.state === "sending") return false;
  markPendingSend(id, { state: "sending" });
  const { session } = pending;
  try {
    const { copyFailed } = await sync.send(
      session.key,
      session.accountId,
      session,
      session.draftId,
    );
    takePendingSend(id);
    showToast({
      message:
        copyFailed === undefined
          ? t.composer.sent
          : t.composer.sentWithoutCopy(errorMessage(copyFailed, t)),
      tone: "info",
    });
    return true;
  } catch (error) {
    markPendingSend(id, { state: "failed", failure: errorMessage(error, t) });
    return false;
  }
}

/**
 * The account a new mail starts from: the account in context, but in All
 * inboxes the one the last mail went out from (if it can still write);
 * otherwise the first account that can.
 */
export function newMailAccount(
  route: Route,
  lastSend: string | undefined,
  accounts: readonly AccountId[],
  canCompose: (accountId: AccountId) => boolean,
): AccountId | undefined {
  const last = accounts.find((id) => id === lastSend);
  const preferred = route?.unified
    ? (last ?? route.accountId)
    : (route?.accountId ?? accounts[0]);
  if (preferred !== undefined && canCompose(preferred)) return preferred;
  // Inside one account that can't write: none. Otherwise the first that can.
  return route && !route.unified ? undefined : accounts.find(canCompose);
}

/** {@link ComposeActions} for the current account. */
export function useComposeActions(): ComposeActions {
  const router = useRouter();
  const store = useUiStore();
  const registry = useAccountRegistry();
  const sync = useDraftSync();
  const t = useT();
  const accounts = useAccounts();
  const route = useRoute();
  const lastSend = useUi((state) => state.settings.lastSendAccount);
  const accountId = newMailAccount(
    route,
    lastSend,
    accounts.map((handle) => handle.account.id),
    (id) =>
      accounts.find((handle) => handle.account.id === id)?.provider.capabilities
        .compose === true,
  );
  const canCompose = accountId !== undefined;

  const actions = useMemo((): Omit<ComposeActions, "canCompose"> => {
    const c = t.composer;
    const quoteTexts = {
      ...c.quote,
      locale: t.locale,
      unknownSender: t.common.unknownSender,
    };
    const canComposeIn = (accountId: AccountId | undefined) =>
      accountId !== undefined &&
      registry.get(accountId)?.provider.capabilities.compose === true;
    /** The account a new mail starts from (see {@link newMailAccount}). */
    const currentAccount = (): AccountId | undefined =>
      newMailAccount(
        router.getRoute(),
        store.getState().settings.lastSendAccount,
        registry.list().map((handle) => handle.account.id),
        canComposeIn,
      );

    const fail = (prefix: string) => (error: unknown) => {
      store.getState().showToast({
        message: `${prefix}: ${errorMessage(error, t)}`,
        tone: "error",
      });
    };

    /**
     * Puts a composer's mail away (it closes, or another mail takes its
     * place): into Drafts, or back onto the queue of the server that held it.
     */
    const putAway = (session: ComposerSession) => {
      if (
        session.schedule &&
        registry.get(session.accountId)?.provider.capabilities.scheduling ===
          "held"
      )
        schedule(session, session.schedule.sendAt);
      else void saveSession(store, sync, session, t);
    };

    /** Makes room for another mail in the composer. */
    const makeRoom = () => {
      const current = store.getState().composer;
      if (!current) return;
      putAway(current);
      if (current.overdue)
        store.getState().showToast({
          message: t.schedule.overdueKept(
            current.subject.trim() || t.common.noSubject,
          ),
          tone: "info",
        });
    };

    /** Opens a composer, putting the open one away first. */
    const open = (init: ComposerInit) => {
      makeRoom();
      const session = store.getState().openComposer(init);
      // Load attachment bytes once; saves upload them again from memory.
      if (session.attachments.some((part) => !part.content)) {
        sync.loadParts(session.accountId, session.attachments).then(
          (attachments) => {
            store
              .getState()
              .updateComposer(session.key, { attachments }, false);
          },
          () => {
            // Each save fetches what's missing again (and reports failures).
          },
        );
      }
      return session;
    };

    /** The account's senders; none if they can't be loaded (mail still works). */
    const sendersOf = (accountId: AccountId) =>
      sync.senders(accountId).catch((): readonly Sender[] => []);

    /** From, signature, Reply-To and Bcc copy of a new composer. */
    const startingAs = (sender: Sender | undefined): Partial<SendingAs> =>
      sender ? sendingAs(sender, { bcc: [] }) : {};

    /**
     * The full message and the address to answer it from (one that isn't
     * set up yet if the mail went to a +tag or catch-all address of yours),
     * then `start` with them.
     */
    const withMessage = (
      { accountId, messageId }: MessageRef,
      failure: string,
      start: (
        accountId: AccountId,
        message: Message,
        senders: readonly Sender[],
        from: Sender | undefined,
      ) => void,
    ) => {
      if (!canComposeIn(accountId)) return;
      Promise.all([
        sync.getMessage(accountId, messageId),
        sendersOf(accountId),
        sync.catchAll(accountId).catch(() => []),
      ])
        .then(([message, senders, catchAll]) => {
          const from = replyFrom(
            message,
            senders,
            catchAll ? { catchAll } : undefined,
          );
          start(accountId, message, senders, from);
        })
        .catch(fail(failure));
    };

    /** Shows a saved draft in the composer (or the open composer, if it's that draft). */
    const openDraft = (accountId: AccountId, draft: Draft) => {
      const current = store.getState().composer;
      if (current?.draftId === draft.id) {
        store
          .getState()
          .updateComposer(current.key, { window: "docked" }, false);
        return;
      }
      open(draftInit(accountId, draft));
    };

    /** A saved draft as a composer's content. */
    const draftInit = (accountId: AccountId, draft: Draft): ComposerInit => {
      const split = splitQuote(draft.html || textToHtml(draft.text));
      const { quote } = split;
      const { body, signature } = splitSignature(split.body);
      return {
        accountId,
        kind: "draft",
        draftId: draft.id,
        ...(draft.from ? { from: draft.from } : {}),
        ...(draft.replyTo ? { replyTo: draft.replyTo } : {}),
        // No block in the draft: none, or the user removed it; keep it so.
        signature:
          signature === undefined
            ? null
            : { address: draft.from?.address ?? "", html: signature },
        to: draft.to,
        cc: draft.cc,
        bcc: draft.bcc,
        showCcBcc: draft.cc.length + draft.bcc.length > 0,
        subject: draft.subject,
        body: mailHtmlToEditor(body),
        ...(quote ? { quote } : {}),
        attachments: draft.attachments,
        ...(draft.threading ? { threading: draft.threading } : {}),
        ...(draft.schedule ? { schedule: draft.schedule } : {}),
        // Only the server's own queue sends such mail, and it's off it now.
        ...(draft.schedule &&
        registry.get(accountId)?.provider.capabilities.scheduling === "held"
          ? { held: true as const }
          : {}),
        focus: "body",
      };
    };

    /** A scheduled mail's draft, keeping its time (a held mail's draft has none). */
    const scheduledDraft = (
      { accountId, messageId }: MessageRef,
      sendAt: string,
    ) =>
      sync.scheduledDraft(accountId, messageId).then((draft): Draft => ({
        ...draft,
        schedule: draft.schedule ?? {
          sendAt: new Date(sendAt),
          by: deviceIdOf(store),
        },
      }));

    /** Schedules a session (closed already) and says so; Undo reopens it. */
    const schedule = (session: ComposerSession, sendAt: Date) => {
      const plan = { sendAt, by: deviceIdOf(store) };
      const { key, accountId } = session;
      sync
        .schedule(
          key,
          accountId,
          { ...session, schedule: plan },
          session.draftId,
          plan,
        )
        .then(
          (messageId) => {
            store.getState().showToast({
              message: t.schedule.scheduledFor(
                formatSendAt(sendAt.toISOString(), { locale: t.locale }),
              ),
              tone: "info",
              revert: () => {
                sync.unschedule(accountId, messageId).then(({ id }) => {
                  resumeDraft(accountId, id);
                }, fail(t.schedule.couldntUnschedule));
              },
            });
          },
          (error: unknown) => {
            // The mail is still there: back into the composer (what's in
            // it meanwhile is a draft).
            const { composer } = store.getState();
            if (composer) void saveSession(store, sync, composer, t);
            store.getState().openComposer({
              ...session,
              dirty: true,
              focus: "body",
              window: "docked",
            });
            fail(t.schedule.couldntSchedule)(error);
          },
        );
    };

    const resumeDraft = (accountId: AccountId, draftId: DraftId) => {
      if (!canComposeIn(accountId)) return;
      sync
        .getDraft(accountId, draftId)
        .then((draft) => {
          openDraft(accountId, draft);
        })
        .catch(fail(c.couldntOpenDraft));
    };

    /**
     * A new mail from `accountId` (or focuses the open composer, if there's
     * no content to fill in), with its default address and signature.
     */
    const startNew = (
      accountId: AccountId | undefined,
      content?: Partial<ComposerInit>,
    ) => {
      const current = store.getState().composer;
      if (current && !content) {
        store
          .getState()
          .updateComposer(
            current.key,
            { window: "docked", focus: "to" },
            false,
          );
        return;
      }
      if (!canComposeIn(accountId) || accountId === undefined) return;
      const session = open({ focus: "to", ...content, accountId, kind: "new" });
      // The default address and its signature, once known.
      void sendersOf(accountId).then((senders) => {
        const composer = store.getState().composer;
        if (composer?.key !== session.key || composer.signature !== undefined)
          return;
        store.getState().updateComposer(
          session.key,
          (() => {
            const sender = defaultSender(senders);
            return sender ? sendingAs(sender, composer) : {};
          })(),
          false,
        );
      });
    };

    return {
      canWriteFrom: canComposeIn,

      compose: () => {
        startNew(currentAccount());
      },

      composeTo: (accountId, to) => {
        const last = store.getState().settings.lastSendAccount as AccountId;
        const from =
          accountId !== undefined && canComposeIn(accountId)
            ? accountId
            : canComposeIn(last)
              ? last
              : currentAccount();
        startNew(from, to.length > 0 ? { to, focus: "body" } : undefined);
      },

      composeFrom: (mailto) => {
        const fields = parseMailto(mailto);
        const last = store.getState().settings.lastSendAccount as AccountId;
        const accountId = canComposeIn(last) ? last : currentAccount();
        if (!fields) {
          startNew(accountId);
          return;
        }
        startNew(accountId, {
          to: fields.to,
          cc: fields.cc,
          bcc: fields.bcc,
          showCcBcc: fields.cc.length + fields.bcc.length > 0,
          subject: fields.subject,
          ...(fields.body ? { body: textToHtml(fields.body) } : {}),
          focus: fields.to.length > 0 ? "body" : "to",
        });
      },

      reply: (original, mode, options) => {
        withMessage(
          original,
          c.couldntReply,
          (accountId, message, senders, from) => {
            const me = registry.get(accountId)?.account.email;
            const mine = [
              ...(me ? [me] : []),
              ...senders.map((sender) => sender.address),
              ...(from ? [from.address] : []),
            ];
            const { to, cc } = replyRecipients(message, mode, mine);
            const sending = startingAs(from);
            open({
              accountId,
              kind: mode,
              ...sending,
              to,
              cc,
              showCcBcc: cc.length > 0 || sending.showCcBcc === true,
              subject: replySubject(message.subject),
              quote: replyQuote(message, quoteTexts),
              threading: threadingFor(message),
              focus: "body",
              ...(options?.ai ? { ai: true } : {}),
            });
          },
        );
      },

      forward: (original) => {
        withMessage(
          original,
          c.couldntForward,
          (accountId, message, _senders, from) => {
            open({
              accountId,
              kind: "forward",
              ...startingAs(from),
              subject: forwardSubject(message.subject),
              quote: forwardQuote(message, quoteTexts),
              attachments: draftAttachments(message),
              threading: { ...threadingFor(message), forward: true },
              focus: "to",
            });
          },
        );
      },

      editDraft: ({ accountId, messageId }) => {
        if (!canComposeIn(accountId)) return;
        sync
          .draftOf(accountId, messageId)
          .then((draft) => {
            openDraft(accountId, draft);
          })
          .catch(fail(c.couldntOpenDraft));
      },

      resumeDraft,

      close: () => {
        const current = store.getState().composer;
        if (!current) return true;
        if (current.overdue) {
          store.getState().updateComposer(
            current.key,
            {
              asking: true,
              window:
                current.window === "minimized" ? "docked" : current.window,
            },
            false,
          );
          return false;
        }
        store.getState().closeComposer(current.key);
        putAway(current);
        return true;
      },

      keepAsDraft: () => {
        const current = store.getState().composer;
        if (!current) return;
        store.getState().closeComposer(current.key);
        void saveSession(store, sync, current, t);
      },

      discard: () => {
        const current = store.getState().composer;
        if (!current) return;
        store.getState().closeComposer(current.key);
        const hadContent =
          current.draftId !== undefined || current.revision > 0;
        sync
          .discard(current.key, current.accountId, current.draftId)
          .catch(fail(c.couldntDeleteDraft));
        if (hadContent) {
          const { draftId, ...rest } = current;
          store.getState().showToast({
            message: c.draftDiscarded,
            tone: "info",
            restoreDraft: rest,
          });
        }
      },

      send: () => {
        const current = store.getState().composer;
        if (!current) return;
        // Save right away, so the mail is a draft while it waits.
        if (current.revision > current.savedRevision)
          void sync
            .save(current.key, current.accountId, current, current.draftId)
            .catch(() => undefined);
        const { settings, queueSend, updateSettings } = store.getState();
        queueSend(current.key, settings.undoSendSeconds * 1000);
        // mailto: links write from the account used last.
        if (settings.lastSendAccount !== current.accountId)
          updateSettings({ lastSendAccount: current.accountId });
      },

      undoSend: (id) => {
        const { pendingSends } = store.getState();
        const pending =
          id === undefined
            ? pendingSends.findLast((p) => p.state === "waiting")
            : pendingSends.find((p) => p.id === id);
        if (!pending || pending.state === "sending") return;
        store.getState().takePendingSend(pending.id);
        makeRoom();
        const { session } = pending;
        store.getState().openComposer({
          ...session,
          dirty: session.revision > session.savedRevision,
          focus: "body",
          window: "docked",
        });
      },

      sendNow: (id) => {
        void sendQueued(store, sync, id, t);
      },

      sendLater: (sendAt) => {
        const current = store.getState().composer;
        if (!current) return;
        store.getState().closeComposer(current.key);
        schedule(current, sendAt);
        const { settings, updateSettings } = store.getState();
        if (settings.lastSendAccount !== current.accountId)
          updateSettings({ lastSendAccount: current.accountId });
      },

      editScheduled: (message, sendAt) => {
        if (!canComposeIn(message.accountId)) return;
        scheduledDraft(message, sendAt).then((draft) => {
          openDraft(message.accountId, draft);
        }, fail(c.couldntOpenDraft));
      },

      sendScheduledNow: (message, sendAt) => {
        if (!canComposeIn(message.accountId)) return;
        scheduledDraft(message, sendAt).then((draft) => {
          // Saved already: it waits out the undo period like a sent mail.
          store
            .getState()
            .queueDraft(
              draftInit(message.accountId, draft),
              store.getState().settings.undoSendSeconds * 1000,
            );
        }, fail(t.schedule.couldntSend));
      },

      attachFiles: (files) => {
        const current = store.getState().composer;
        const accountId = current?.accountId ?? currentAccount();
        if (
          files.length === 0 ||
          accountId === undefined ||
          !canComposeIn(accountId)
        )
          return;
        const max =
          registry.get(accountId)?.provider.capabilities.maxAttachmentBytes ??
          Number.POSITIVE_INFINITY;
        const total =
          (current ? sentBytes(current) : 0) +
          files.reduce((sum, file) => sum + file.size, 0);
        if (total > max) {
          store.getState().showToast({
            message: c.tooBigToAttach(
              megabytes(total, t.locale),
              megabytes(max, t.locale),
            ),
            tone: "error",
          });
          return;
        }
        const added = files.map((file) => attachmentFromFile(file, false));
        if (current)
          store.getState().updateComposer(
            current.key,
            {
              attachments: [...current.attachments, ...added],
              window:
                current.window === "minimized" ? "docked" : current.window,
            },
            true,
          );
        else open({ accountId, kind: "new", attachments: added, focus: "to" });
      },

      restoreDraft: (session) => {
        makeRoom();
        store.getState().openComposer({
          ...session,
          dirty: true,
          focus: "body",
          window: "docked",
        });
      },
    };
  }, [registry, router, store, sync, t]);

  return useMemo(() => ({ ...actions, canCompose }), [actions, canCompose]);
}
