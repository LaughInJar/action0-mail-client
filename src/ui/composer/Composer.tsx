import { useEffect, useMemo, useRef, useState } from "react";
import { useAccounts } from "../../accounts/context";
import { isValidAddress } from "../../core/addresses";
import type { AccountId } from "../../core/ids";
import { useDraftSync } from "../../data/drafts";
import { buildMailDocument } from "../../security/mailDocument";
import { sanitizeMailHtml } from "../../security/sanitize";
import { fromAddress } from "../../core/compose";
import type { Sender } from "../../core/model";
import type { OutgoingAttachment } from "../../core/compose";
import { errorMessage } from "../common/errorMessage";
import { useChangeSenders, useSendersOf } from "../../data/senders";
import { useRouter, useUi, useUiStore } from "../../state/context";
import type {
  ComposerSession,
  MenuPosition,
  UiActions,
} from "../../state/uiStore";
import { formatBytes, formatSendAt } from "../common/format";
import { belowElement } from "../common/menuPosition";
import { SendLaterMenu } from "../schedule/SendLaterMenu";
import { Icon } from "../common/Icon";
import { IconButton } from "../common/IconButton";
import { useAsk } from "../common/useAsk";
import { useFocusTrap } from "../common/useFocusTrap";
import { SafeHtmlFrame } from "../reader/SafeHtmlFrame";
import { AddressField } from "./AddressField";
import { sendingAs, sentBytes, type SendingAs } from "../../compose/session";
import { openAddressSettings } from "../settings/addressSettingsLink";
import { megabytes } from "../common/files";
import { COMPOSER_IDS } from "./ids";
import { useComposerFiles } from "./useComposerFiles";
import { RichTextEditor } from "./RichTextEditor";
import { TemplatePicker } from "../templates/TemplatePicker";
import type { Editor } from "@tiptap/react";
import { ComposerAi } from "./ComposerAi";
import { useAiSetUp } from "../ai/useAi";
import type { ComposeActions } from "./useComposeActions";
import { useT } from "../../i18n/context";

/** The From list's "Add an address…" entry. */
const ADD_ADDRESS = "add-address";

/** Props of {@link Composer}. */
export interface ComposerProps {
  readonly actions: ComposeActions;
  /** Tablets and phones: a full-screen, modal composer. */
  readonly fullScreen: boolean;
}

/**
 * The open composer: docked at the bottom right on desktop (minimizable,
 * enlargeable), full screen elsewhere. Esc closes and keeps the draft,
 * Ctrl/⌘+Enter sends.
 */
export function Composer(props: ComposerProps) {
  const session = useUi((state) => state.composer);
  return session ? <ComposerWindow {...props} session={session} /> : null;
}

function ComposerWindow({
  actions,
  fullScreen,
  session,
}: ComposerProps & { readonly session: ComposerSession }) {
  const store = useUiStore();
  const spellcheck = useUi((state) => state.settings.spellcheck);
  const sync = useDraftSync();
  const accounts = useAccounts();
  const rootRef = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Asking about the missing subject: what Send anyway then does. */
  const [confirmNoSubject, setConfirmNoSubject] = useState<{
    readonly go: () => void;
  } | null>(null);
  /** The Send later menu, open below its button. */
  const [sendLaterAt, setSendLaterAt] = useState<MenuPosition | null>(null);
  const sendLaterRef = useRef<HTMLButtonElement>(null);
  const canSchedule =
    accounts.find((handle) => handle.account.id === session.accountId)?.provider
      .capabilities.scheduling !== undefined;
  const files = useComposerFiles(session, rootRef, setProblem);
  const pickerRef = useRef<HTMLInputElement>(null);
  const t = useT();
  // The AI field: Reply with AI opens the composer with it.
  const aiReady = useAiSetUp().length > 0;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [aiOpen, setAiOpen] = useState(session.ai === true);
  const [aiFocus, setAiFocus] = useState(0);
  const [aiWrites, setAiWrites] = useState(false);
  /**
   * The AI is rewriting: what the editor shows isn't the draft until it's
   * done, so saving, closing or sending never gets half a text.
   */
  const rewriting = useRef(false);
  const openAi = () => {
    setAiOpen(true);
    setAiFocus((count) => count + 1);
  };
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const ask = useAsk();
  const c = t.composer;

  useFocusTrap(rootRef, fullScreen);
  // The first field to fill in: To for new mail, the text for replies.
  const [initialFocus] = useState(session.focus);
  useEffect(() => {
    if (initialFocus === "to")
      document.getElementById(COMPOSER_IDS.to)?.focus();
  }, [initialFocus]);
  const sendAnywayRef = useRef<HTMLButtonElement>(null);
  const asking = confirmNoSubject !== null;
  useEffect(() => {
    if (asking) sendAnywayRef.current?.focus();
  }, [asking]);

  const { key } = session;
  const update = (
    patch: Parameters<UiActions["updateComposer"]>[1],
    edit = true,
  ) => {
    store.getState().updateComposer(key, patch, edit);
  };
  const minimized = session.window === "minimized" && !fullScreen;
  const title = session.subject.trim() || c.titles[session.kind];
  const composeAccounts = accounts.filter(
    (handle) => handle.provider.capabilities.compose,
  );
  // Every address of every account that can write mail.
  const sendersByAccount = useSendersOf(
    composeAccounts.map((handle) => handle.account.id),
  );
  const fromChoices = composeAccounts.flatMap(
    ({
      account,
    }): {
      readonly accountId: AccountId;
      readonly sender: Sender;
    }[] => {
      const senders = sendersByAccount.get(account.id);
      return senders?.length
        ? senders.map((sender) => ({ accountId: account.id, sender }))
        : [
            {
              accountId: account.id,
              sender: {
                address: account.email,
                isDefault: true,
                signature: "",
              },
            },
          ];
    },
  );
  const fromValue = (accountId: AccountId, address: string) =>
    `${accountId} ${address.toLowerCase()}`;
  // An address of yours that isn't set up (a reply to a +tag or catch-all
  // address): offered as it is, with "Add this address".
  const unlisted = session.from &&
    sendersByAccount.has(session.accountId) &&
    !fromChoices.some(
      (choice) =>
        fromValue(choice.accountId, choice.sender.address) ===
        fromValue(session.accountId, session.from?.address ?? ""),
    ) && {
      accountId: session.accountId,
      sender: {
        ...session.from,
        isDefault: false,
        signature: session.signature?.html ?? "",
        setUp: false as const,
      },
    };
  if (unlisted) fromChoices.push(unlisted);
  const editable = composeAccounts.filter(
    (handle) => handle.provider.capabilities.editSenders,
  );
  const currentFrom = fromValue(
    session.accountId,
    session.from?.address ??
      fromChoices.find(
        (choice) =>
          choice.accountId === session.accountId && choice.sender.isDefault,
      )?.sender.address ??
      "",
  );
  const currentSender = fromChoices.find(
    (choice) =>
      fromValue(choice.accountId, choice.sender.address) === currentFrom,
  )?.sender;
  /** Sends from another address, or another account (the draft moves). */
  const chooseFrom = (accountId: AccountId, sender: Sender) => {
    const sending = sendingAs(sender, session, currentSender);
    if (accountId !== session.accountId) {
      switchAccount(accountId, sending);
      return;
    }
    update(sending);
  };
  const router = useRouter();
  /** Settings at the addresses: this account's, or the first that has them. */
  const addAnAddress = () => {
    const target =
      editable.find((handle) => handle.account.id === session.accountId) ??
      editable[0];
    if (target) openAddressSettings(router, target.account.id);
  };
  const changeSenders = useChangeSenders();
  /** Keeps the not-set-up address as one of the account's. */
  const addThisAddress = (sender: Sender) => {
    changeSenders
      .mutateAsync({
        accountId: session.accountId,
        change: ({ senders, catchAll }) => ({
          senders: [
            ...senders,
            {
              address: sender.address,
              ...(sender.name ? { name: sender.name } : {}),
              isDefault: false,
            },
          ],
          catchAll,
        }),
      })
      .then(
        () => {
          store.getState().showToast({
            message: c.addressAdded(sender.address),
            tone: "info",
          });
        },
        (error: unknown) => {
          setProblem(c.couldntAddAddress(errorMessage(error, t)));
        },
      );
  };

  /** Checks the mail, then sends it (or does `go`: schedule it). */
  const trySend = (skipSubjectCheck = false, go = actions.send) => {
    if (aiWrites) {
      setProblem(t.ai.stillWriting);
      return;
    }
    const recipients = [...session.to, ...session.cc, ...session.bcc];
    const invalid = recipients.find((a) => !isValidAddress(a.address));
    if (recipients.length === 0) {
      setProblem(c.addRecipient);
      document.getElementById(COMPOSER_IDS.to)?.focus();
      return;
    }
    if (invalid) {
      setProblem(c.invalidAddress(invalid.address));
      return;
    }
    const bytes = sentBytes(session);
    if (bytes > files.maxBytes) {
      setProblem(
        c.tooBigToSend(
          megabytes(bytes, t.locale),
          megabytes(files.maxBytes, t.locale),
        ),
      );
      return;
    }
    if (!skipSubjectCheck && !session.subject.trim()) {
      setConfirmNoSubject({ go });
      return;
    }
    setProblem(null);
    go();
  };
  /** Schedules the mail for `sendAt`, after the same checks. */
  const trySendLater = (sendAt: Date) => {
    trySend(false, () => {
      actions.sendLater(sendAt);
    });
  };
  /** The main button: Send, or Schedule for a scheduled mail being edited. */
  const sendOrSchedule = () => {
    if (session.schedule) trySendLater(session.schedule.sendAt);
    else trySend();
  };
  const openSendLater = () => {
    const button = sendLaterRef.current;
    if (button) setSendLaterAt(belowElement(button));
  };
  const when = (date: Date) =>
    formatSendAt(date.toISOString(), { locale: t.locale });
  /** Closing a mail whose send time has passed: what happens to it? */
  const askOverdue = async (overdue: Date) => {
    const o = t.schedule.overdue;
    const answer = await ask({
      title: o.title,
      message: o.message(
        session.subject.trim() || t.common.noSubject,
        when(overdue),
      ),
      options: [
        { value: "send", label: o.send, tone: "primary" },
        ...(canSchedule ? [{ value: "time", label: o.time }] : []),
        { value: "draft", label: o.draft },
      ],
      cancelLabel: o.back,
    });
    if (answer === "send") trySend();
    else if (answer === "time") openSendLater();
    else if (answer === "draft") actions.keepAsDraft();
  };
  const askOverdueRef = useRef(askOverdue);
  useEffect(() => {
    askOverdueRef.current = askOverdue;
  });
  useEffect(() => {
    const { composer, updateComposer } = store.getState();
    if (!session.asking || composer?.key !== key || !composer.asking) return;
    updateComposer(key, { asking: false }, false);
    if (composer.overdue) void askOverdueRef.current(composer.overdue);
  }, [session.asking, key, store]);

  const onKeyDown = (event: KeyboardEvent) => {
    // The Send later menu or its dialog has the keys.
    if (sendLaterAt) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.shiftKey && event.key === "Enter" && canSchedule) {
      event.preventDefault();
      openSendLater();
    } else if (mod && event.key === "Enter") {
      event.preventDefault();
      sendOrSchedule();
    } else if (mod && event.key.toLowerCase() === "j" && aiReady) {
      event.preventDefault();
      openAi();
    } else if (mod && event.shiftKey && event.key.toLowerCase() === "e") {
      event.preventDefault();
      setTemplatesOpen(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (confirmNoSubject) setConfirmNoSubject(null);
      else actions.close();
    } else if (
      mod &&
      event.shiftKey &&
      ["c", "b"].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      update({ showCcBcc: true }, false);
      const field =
        event.key.toLowerCase() === "c" ? COMPOSER_IDS.cc : COMPOSER_IDS.bcc;
      requestAnimationFrame(() => document.getElementById(field)?.focus());
    }
  };

  // Keys for the whole composer. Listened for on the document, so fields
  // inside (suggestions, the link field) handle and stop them first.
  const onKeyDownRef = useRef(onKeyDown);
  useEffect(() => {
    onKeyDownRef.current = onKeyDown;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target)
      )
        onKeyDownRef.current(event);
    };
    document.addEventListener("keydown", listener);
    return () => {
      document.removeEventListener("keydown", listener);
    };
  }, []);

  const switchAccount = (accountId: AccountId, sending: SendingAs) => {
    const from = session.accountId;
    if (accountId === from) return;
    const target = accounts.find((handle) => handle.account.id === accountId);
    const max =
      target?.provider.capabilities.maxAttachmentBytes ??
      Number.POSITIVE_INFINITY;
    if (sentBytes(session) > max) {
      setProblem(
        t.composer.tooBigForAccount(
          target?.account.email ?? "",
          megabytes(max, t.locale),
        ),
      );
      return;
    }
    // The draft moves: delete it in the old account, save it in the new one.
    const move = (loaded: readonly OutgoingAttachment[]) => {
      const current = store.getState().composer;
      // Closed, or moved elsewhere meanwhile.
      if (current?.key !== key || current.accountId !== from) return;
      void sync.discard(key, from, current.draftId).catch(() => undefined);
      const bytes = new Map(loaded.map((part) => [part.id, part.content]));
      const { draftId, held: _held, ...rest } = current;
      store.getState().openComposer({
        ...rest,
        ...sending,
        accountId,
        // Not on the new account's queue yet, if its server has one.
        ...(target?.provider.capabilities.scheduling === "held"
          ? { held: true as const }
          : {}),
        // Parts of the old account's mail come along as bytes.
        attachments: rest.attachments.map((part) => {
          const content = part.content ?? bytes.get(part.id);
          return content ? { ...part, content } : part;
        }),
        ...(rest.threading
          ? {
              threading: {
                references: rest.threading.references,
                ...(rest.threading.inReplyTo
                  ? { inReplyTo: rest.threading.inReplyTo }
                  : {}),
              },
            }
          : {}),
        dirty: true,
      });
    };
    if (session.attachments.every((part) => part.content)) {
      move(session.attachments);
      return;
    }
    sync.loadParts(from, session.attachments).then(move, (error: unknown) => {
      setProblem(t.composer.couldntSave(errorMessage(error, t)));
    });
  };

  const saveStatus = session.saving
    ? t.common.saving
    : session.saveError !== undefined
      ? t.common.notSaved
      : session.savedRevision > 0 && session.savedRevision === session.revision
        ? t.common.saved
        : "";

  const frame = fullScreen
    ? "fixed inset-0 z-50 pt-[env(safe-area-inset-top)] pb-[var(--safe-bottom)]"
    : session.window === "expanded"
      ? "fixed inset-x-[6vw] inset-y-[5vh] z-40 rounded-lg border shadow-2xl"
      : minimized
        ? "fixed right-4 bottom-0 z-40 w-80 rounded-t-lg border border-b-0 shadow-xl"
        : "fixed right-4 bottom-0 z-40 h-[min(40rem,calc(100dvh-4rem))] w-[min(36rem,calc(100vw-2rem))] rounded-t-lg border border-b-0 shadow-2xl";

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal={fullScreen}
      aria-label={title}
      data-own-keys=""
      tabIndex={-1}
      className={`${frame} flex flex-col border-zinc-300 bg-white text-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100`}
    >
      <header className="flex min-h-11 shrink-0 items-center gap-1 rounded-t-lg bg-zinc-100 px-2 dark:bg-zinc-900">
        {fullScreen && (
          <IconButton
            label={c.closeKeepsDraft}
            icon="arrow-left"
            onClick={actions.close}
          />
        )}
        {minimized ? (
          <button
            type="button"
            onClick={() => {
              update({ window: "docked" }, false);
            }}
            className="min-w-0 flex-1 truncate px-2 py-2 text-left text-sm font-semibold"
          >
            {title}
          </button>
        ) : (
          <h2 className="min-w-0 flex-1 truncate px-2 text-sm font-semibold">
            {title}
          </h2>
        )}
        <span className="text-xs text-zinc-500" aria-live="polite">
          {saveStatus}
        </span>
        {session.saveError !== undefined && (
          <button
            type="button"
            title={session.saveError}
            onClick={() => {
              update({}, true);
            }}
            className="rounded px-1.5 text-xs font-medium text-blue-700 hover:bg-zinc-200 dark:text-blue-300 dark:hover:bg-zinc-800"
          >
            {c.retry}
          </button>
        )}
        {fullScreen ? (
          <>
            {canSchedule && (
              <button
                ref={sendLaterRef}
                type="button"
                aria-label={t.schedule.options}
                title={t.schedule.options}
                aria-haspopup="menu"
                onClick={openSendLater}
                className="grid size-9 shrink-0 place-items-center rounded-md text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800 pointer-coarse:size-11"
              >
                <Icon name="clock" className="size-4" />
              </button>
            )}
            <button
              type="button"
              onClick={sendOrSchedule}
              className="ml-1 flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white pointer-coarse:min-h-11"
            >
              <Icon
                name={session.schedule ? "clock" : "send"}
                className="size-4"
              />
              {session.schedule ? t.schedule.schedule : c.send}
            </button>
          </>
        ) : (
          <>
            <IconButton
              label={minimized ? c.restore : c.minimize}
              icon={minimized ? "chevron-up" : "minus"}
              onClick={() => {
                update({ window: minimized ? "docked" : "minimized" }, false);
              }}
            />
            <IconButton
              label={session.window === "expanded" ? c.smaller : c.larger}
              icon={session.window === "expanded" ? "minimize" : "maximize"}
              onClick={() => {
                update(
                  {
                    window:
                      session.window === "expanded" ? "docked" : "expanded",
                  },
                  false,
                );
              }}
            />
            <IconButton
              label={c.closeEscKeepsDraft}
              icon="x"
              onClick={actions.close}
            />
          </>
        )}
      </header>

      {!minimized && (
        <>
          {fromChoices.length > 1 && (
            <div className="flex items-center gap-2 border-b border-zinc-200 px-3 py-1 dark:border-zinc-800">
              <label
                htmlFor="composer-from"
                className="w-8 shrink-0 text-sm text-zinc-500"
              >
                {t.common.from}
              </label>
              <select
                id="composer-from"
                value={currentFrom}
                onChange={(event) => {
                  if (event.target.value === ADD_ADDRESS) {
                    addAnAddress();
                    return;
                  }
                  const choice = fromChoices.find(
                    ({ accountId, sender }) =>
                      fromValue(accountId, sender.address) ===
                      event.target.value,
                  );
                  if (choice) chooseFrom(choice.accountId, choice.sender);
                }}
                className="min-w-0 flex-1 bg-transparent py-1 text-sm pointer-coarse:min-h-11"
              >
                {fromChoices.map(({ accountId, sender }) => {
                  // Not set up: just the address, so the note fits.
                  const label =
                    sender.setUp === false
                      ? c.notSetUp(sender.address)
                      : sender.name
                        ? `${sender.name} <${sender.address}>`
                        : sender.address;
                  return (
                    <option
                      key={fromValue(accountId, sender.address)}
                      value={fromValue(accountId, sender.address)}
                    >
                      {label}
                    </option>
                  );
                })}
                {editable.length > 0 && (
                  <option value={ADD_ADDRESS}>{c.addAnAddress}</option>
                )}
              </select>
              {currentSender?.setUp === false && (
                <button
                  type="button"
                  title={c.addThisAddressHint(currentSender.address)}
                  disabled={changeSenders.isPending}
                  onClick={() => {
                    addThisAddress(currentSender);
                  }}
                  className="shrink-0 rounded px-2 py-1 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:text-blue-300 dark:hover:bg-blue-500/15 pointer-coarse:min-h-11"
                >
                  {c.addThisAddress}
                </button>
              )}
            </div>
          )}
          {session.replyTo?.map((address) => (
            <div
              key={address.address}
              className="flex items-center gap-2 border-b border-zinc-200 px-3 py-1 text-sm dark:border-zinc-800"
            >
              <span className="shrink-0 text-zinc-500">{t.common.replyTo}</span>
              <span className="min-w-0 flex-1 truncate">
                {address.name
                  ? `${address.name} <${address.address}>`
                  : address.address}
              </span>
              <IconButton
                label={c.removeReplyTo}
                icon="x"
                onClick={() => {
                  update({
                    replyTo: (session.replyTo ?? []).filter(
                      (other) => other !== address,
                    ),
                  });
                }}
              />
            </div>
          ))}
          <AddressField
            id={COMPOSER_IDS.to}
            label={t.common.to}
            accountId={session.accountId}
            value={session.to}
            onChange={(to) => {
              setProblem(null);
              update({ to });
            }}
            trailing={
              !session.showCcBcc && (
                <button
                  type="button"
                  onClick={() => {
                    update({ showCcBcc: true }, false);
                    requestAnimationFrame(() =>
                      document.getElementById(COMPOSER_IDS.cc)?.focus(),
                    );
                  }}
                  className="shrink-0 rounded px-1.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
                >
                  {c.ccBcc}
                </button>
              )
            }
          />
          {session.showCcBcc && (
            <>
              <AddressField
                id={COMPOSER_IDS.cc}
                label={t.common.cc}
                accountId={session.accountId}
                value={session.cc}
                onChange={(cc) => {
                  update({ cc });
                }}
              />
              <AddressField
                id={COMPOSER_IDS.bcc}
                label={t.common.bcc}
                accountId={session.accountId}
                value={session.bcc}
                onChange={(bcc) => {
                  update({ bcc });
                }}
              />
            </>
          )}
          <input
            id={COMPOSER_IDS.subject}
            aria-label={c.subject}
            placeholder={c.subject}
            spellCheck={spellcheck}
            value={session.subject}
            onChange={(event) => {
              update({ subject: event.target.value });
            }}
            className="shrink-0 border-b border-zinc-200 bg-transparent px-3 py-2 text-sm outline-none dark:border-zinc-800 pointer-coarse:min-h-11"
          />
          {templatesOpen && (
            <TemplatePicker
              editor={editor}
              session={session}
              onSubject={(subject) => {
                update({ subject }, true);
              }}
              onClose={() => {
                setTemplatesOpen(false);
              }}
            />
          )}
          {aiReady && aiOpen && (
            <ComposerAi
              editor={editor}
              session={session}
              from={currentSender && fromAddress(currentSender)}
              focusSignal={aiFocus}
              onWriting={(mode) => {
                rewriting.current = mode !== null && mode !== "write";
                setAiWrites(mode !== null);
                if (mode === null)
                  setProblem((shown) =>
                    shown === t.ai.stillWriting ? null : shown,
                  );
              }}
              onClose={() => {
                setAiOpen(false);
                editor?.commands.focus();
              }}
            />
          )}
          <RichTextEditor
            tables
            onEditor={setEditor}
            {...(aiReady ? { onAi: openAi } : {})}
            onTemplates={() => {
              setTemplatesOpen(true);
            }}
            initialHtml={session.body}
            // Reply with AI starts in the AI field instead.
            focusOnOpen={initialFocus === "body" && !session.ai}
            imageUrls={files.imageUrls}
            onFiles={(added) => files.addFiles(added, true)}
            onChange={(body) => {
              if (!rewriting.current) update({ body });
            }}
          />
          {session.signature?.html && (
            <SignatureBlock
              html={session.signature.html}
              onRemove={() => {
                update({ signature: null });
              }}
            />
          )}
          {session.quote && (
            <QuotedOriginal
              html={session.quote.html}
              kind={session.kind}
              onRemove={() => {
                // Inline images only the quote showed are left out when saving.
                const { quote, ...rest } = session;
                store.getState().openComposer({ ...rest, dirty: true });
              }}
            />
          )}
          <AttachedFiles
            session={session}
            onRemove={(id) => {
              update({
                attachments: session.attachments.filter((p) => p.id !== id),
              });
            }}
          />
          {problem && (
            <p
              role="alert"
              className="shrink-0 border-t border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
            >
              {problem}
            </p>
          )}
          {confirmNoSubject && (
            <div
              role="alertdialog"
              aria-label={c.noSubjectAsk}
              className="flex shrink-0 flex-wrap items-center gap-2 border-t border-zinc-200 bg-amber-50 px-3 py-2 text-sm dark:border-zinc-800 dark:bg-amber-950"
            >
              <span className="min-w-0 flex-1">{c.noSubjectAsk}</span>
              <button
                type="button"
                ref={sendAnywayRef}
                onClick={() => {
                  const go = confirmNoSubject.go;
                  setConfirmNoSubject(null);
                  trySend(true, go);
                }}
                className="rounded-md bg-blue-600 px-3 py-1 font-semibold text-white pointer-coarse:min-h-11"
              >
                {c.sendAnyway}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmNoSubject(null);
                  document.getElementById(COMPOSER_IDS.subject)?.focus();
                }}
                className="rounded-md px-3 py-1 hover:bg-amber-100 dark:hover:bg-amber-900 pointer-coarse:min-h-11"
              >
                {t.common.cancel}
              </button>
            </div>
          )}
          {session.overdue && !session.schedule && (
            <div
              role="status"
              className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-zinc-200 bg-amber-50 px-3 py-1.5 text-sm text-amber-950 dark:border-zinc-800 dark:bg-amber-950 dark:text-amber-100"
            >
              <Icon name="clock" className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 basis-48">
                {t.schedule.overdueLine(when(session.overdue))}
              </span>
              {canSchedule && (
                <button
                  type="button"
                  onClick={openSendLater}
                  className="rounded px-2 py-0.5 font-medium hover:bg-amber-100 dark:hover:bg-amber-900 pointer-coarse:min-h-11"
                >
                  {t.schedule.newTime}
                </button>
              )}
            </div>
          )}
          {session.schedule && (
            <div className="flex shrink-0 items-center gap-2 border-t border-zinc-200 bg-blue-50 px-3 py-1.5 text-sm text-blue-900 dark:border-zinc-800 dark:bg-blue-950 dark:text-blue-100">
              <Icon name="clock" className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t.schedule.scheduledLine(when(session.schedule.sendAt))}
              </span>
              <button
                type="button"
                onClick={openSendLater}
                className="rounded px-2 py-0.5 font-medium hover:bg-blue-100 dark:hover:bg-blue-900 pointer-coarse:min-h-11"
              >
                {t.schedule.changeTime}
              </button>
            </div>
          )}
          <footer className="flex shrink-0 items-center gap-2 border-t border-zinc-200 px-3 py-2 dark:border-zinc-800">
            {!fullScreen && (
              <div className="flex">
                <button
                  type="button"
                  onClick={sendOrSchedule}
                  className={`flex items-center gap-1.5 bg-blue-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 ${canSchedule ? "rounded-l-md" : "rounded-md"}`}
                >
                  <Icon
                    name={session.schedule ? "clock" : "send"}
                    className="size-4"
                  />
                  {session.schedule ? t.schedule.schedule : c.send}
                  <kbd className="ml-1 font-sans text-xs font-normal opacity-75 pointer-coarse:hidden">
                    {c.sendKey}
                  </kbd>
                </button>
                {canSchedule && (
                  <button
                    ref={sendLaterRef}
                    type="button"
                    aria-label={t.schedule.options}
                    title={t.schedule.options}
                    aria-haspopup="menu"
                    onClick={openSendLater}
                    className="grid place-items-center rounded-r-md border-l border-blue-500 bg-blue-600 px-1.5 text-white hover:bg-blue-700"
                  >
                    <Icon name="chevron-down" className="size-4" />
                  </button>
                )}
              </div>
            )}
            <IconButton
              label={c.attachFiles}
              icon="paperclip"
              onClick={() => pickerRef.current?.click()}
            />
            <input
              ref={pickerRef}
              type="file"
              multiple
              hidden
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => {
                files.addFiles(Array.from(event.target.files ?? []), false);
                event.target.value = "";
              }}
            />
            <div className="flex-1" />
            <IconButton
              label={c.discardDraft}
              icon="trash"
              onClick={actions.discard}
            />
          </footer>
          {files.dragOver && (
            <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-t-lg border-2 border-dashed border-blue-500 bg-blue-50/85 p-6 text-center text-sm font-medium text-blue-900 dark:bg-blue-950/85 dark:text-blue-100">
              {c.dropHint}
            </div>
          )}
        </>
      )}
      {sendLaterAt && (
        <SendLaterMenu
          at={sendLaterAt}
          {...(session.schedule
            ? {
                current: session.schedule.sendAt.toISOString(),
                extra: [
                  {
                    id: "send-now",
                    label: t.schedule.sendNow,
                    icon: "send",
                    run: () => {
                      update({ schedule: undefined });
                      trySend();
                    },
                  },
                  {
                    id: "dont-schedule",
                    label: t.schedule.dontSchedule,
                    icon: "x",
                    run: () => {
                      update({ schedule: undefined });
                    },
                  },
                ],
              }
            : {})}
          onPick={trySendLater}
          onClose={() => {
            setSendLaterAt(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * The signature, exactly as it will be sent (sandboxed, like a mail; your
 * own signature may show its images). Its text is edited in Settings.
 */
function SignatureBlock({
  html,
  onRemove,
}: {
  html: string;
  onRemove: () => void;
}) {
  const srcDoc = useMemo(
    () =>
      buildMailDocument(sanitizeMailHtml(html).html, {
        allowRemoteContent: true,
      }),
    [html],
  );
  const c = useT().composer;
  return (
    <div className="max-h-[30%] shrink-0 overflow-y-auto px-3 py-1.5">
      <div className="group/signature relative rounded border border-dashed border-zinc-300 dark:border-zinc-700">
        <SafeHtmlFrame srcDoc={srcDoc} title={c.signature} shortcuts={false} />
        <button
          type="button"
          aria-label={c.removeSignature}
          title={c.removeSignature}
          onClick={onRemove}
          className="absolute top-1 right-1 grid size-6 place-items-center rounded bg-white/90 text-zinc-500 shadow-sm hover:text-zinc-900 dark:bg-zinc-800/90 dark:text-zinc-300 dark:hover:text-white pointer-coarse:size-11"
        >
          <Icon name="x" className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** The quoted original, collapsed by default; expanded it shows sandboxed. */
function QuotedOriginal({
  html,
  kind,
  onRemove,
}: {
  html: string;
  kind: ComposerSession["kind"];
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const srcDoc = useMemo(
    () => (open ? buildMailDocument(html, { allowRemoteContent: false }) : ""),
    [open, html],
  );
  const t = useT();
  const c = t.composer;
  const forward = kind === "forward";
  const toggle = open ? c.hideQuoted(forward) : c.showQuoted(forward);
  return (
    <div className="max-h-[40%] shrink-0 overflow-y-auto border-t border-zinc-200 px-3 py-1.5 dark:border-zinc-800">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-label={toggle}
          title={toggle}
          onClick={() => {
            setOpen(!open);
          }}
          className="grid h-5 w-8 place-items-center rounded bg-zinc-200 text-zinc-600 hover:bg-zinc-300 dark:bg-zinc-800 dark:text-zinc-300 pointer-coarse:h-11 pointer-coarse:w-14"
        >
          <Icon name="more" className="size-4" />
        </button>
        <span className="flex-1 text-xs text-zinc-500">
          {c.quoted(forward)}
        </span>
        <button
          type="button"
          onClick={onRemove}
          className="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
        >
          {t.common.remove}
        </button>
      </div>
      {open && (
        <div className="mt-1.5 rounded border border-zinc-200 dark:border-zinc-800">
          <SafeHtmlFrame
            srcDoc={srcDoc}
            title={c.quotedFrame(forward)}
            shortcuts={false}
          />
        </div>
      )}
    </div>
  );
}

/** The mail's files (not the inline images), removable. */
function AttachedFiles({
  session,
  onRemove,
}: {
  session: ComposerSession;
  onRemove: (id: string) => void;
}) {
  const files = session.attachments.filter(
    (part) => part.contentId === undefined,
  );
  const t = useT();
  if (files.length === 0) return null;
  return (
    <ul
      aria-label={t.reader.attachments}
      className="flex max-h-28 shrink-0 flex-wrap gap-1.5 overflow-y-auto border-t border-zinc-200 px-3 py-2 dark:border-zinc-800"
    >
      {files.map((part) => (
        <li
          key={part.id}
          className="flex max-w-full items-center gap-1.5 rounded-md border border-zinc-200 py-0.5 pr-0.5 pl-2 text-xs dark:border-zinc-700 pointer-coarse:py-0"
        >
          <Icon name="paperclip" className="size-3.5 shrink-0 text-zinc-500" />
          <span className="truncate">{part.filename}</span>
          <span className="shrink-0 text-zinc-500">
            {formatBytes(part.size, t.locale)}
          </span>
          <button
            type="button"
            aria-label={t.composer.removeItem(part.filename)}
            onClick={() => {
              onRemove(part.id);
            }}
            className="grid size-6 shrink-0 place-items-center rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:size-11"
          >
            <Icon name="x" className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}
