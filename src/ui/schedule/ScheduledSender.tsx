import { useEffect, useRef, useState } from "react";
import { isMailError } from "../../core/errors";
import { Retries, worthRetrying } from "../../core/retry";
import { isDue, isMissed } from "../../core/schedule";
import { useDraftSync } from "../../data/drafts";
import { useScheduledMail, type ScheduledEntry } from "../../data/scheduled";
import { useT } from "../../i18n/context";
import { deviceIdOf } from "../../state/device";
import { useRouter, useUiStore } from "../../state/context";
import { errorMessage } from "../common/errorMessage";
import { formatSendAt } from "../common/format";
import { ALL_INBOXES_FROM } from "../mailboxes/allInboxes";
import { useAccounts } from "../../accounts/context";

/** How often due mail is looked for. */
export const SEND_CHECK_MS = 15_000;

/** A mail at its time: with another time, it's to be sent again. */
const keyOf = ({ accountId, message }: ScheduledEntry) =>
  `${accountId}|${message.id}|${message.sendAt}`;

/**
 * Sends scheduled mail that waits in Drafts once it's due, while the app
 * runs (also in the background and, in the desktop app, from the tray).
 * If that fails for a reason that may pass (no connection), it's tried
 * again until the mail is too late: mail more than 30 minutes late isn't
 * sent unasked. A bar shows that, and mail that a server refused, with Send
 * now and Open; and mail that may or may not have gone out.
 */
export function ScheduledSender() {
  const { entries } = useScheduledMail(true);
  const sync = useDraftSync();
  const store = useUiStore();
  const router = useRouter();
  const accounts = useAccounts();
  const t = useT();
  const s = t.schedule;
  const [now, setNow] = useState(() => Date.now());
  /** What was tried in this run, and when again. */
  const retries = useRef(new Retries());
  /** Why mail was refused; trying again won't help. */
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  /** Subjects of mail that may have gone out: the connection broke off. */
  const [unconfirmed, setUnconfirmed] = useState<readonly string[]>([]);
  /** Mail the bar sent, or that the user said "Not now" to, in this run. */
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const timer = setInterval(tick, SEND_CHECK_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("online", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("online", tick);
    };
  }, []);

  /** Not while it's open in the composer, or waiting to go out already. */
  const busy = (draftId: string) => {
    const { composer, pendingSends } = store.getState();
    return (
      composer?.draftId === draftId ||
      pendingSends.some((pending) => pending.session.draftId === draftId)
    );
  };

  const send = (entry: ScheduledEntry, asked = false) => {
    const key = keyOf(entry);
    retries.current.started(key);
    const subject = entry.message.subject.trim() || t.common.noSubject;
    sync.sendScheduled(entry.accountId, entry.message.id, busy).then(
      (sent) => {
        if (!sent) retries.current.skipped(key, Date.now());
        else
          store.getState().showToast({
            message:
              sent.copyFailed === undefined
                ? s.sent(subject)
                : s.sentWithoutCopy(subject, errorMessage(sent.copyFailed, t)),
            tone: "info",
          });
      },
      (error: unknown) => {
        if (isMailError(error) && error.reason === "sendUnconfirmed") {
          setUnconfirmed((before) => [...before, subject]);
          return;
        }
        const why = errorMessage(error, t);
        const again = worthRetrying(error);
        const first = retries.current.failed(key, Date.now());
        if (!again) {
          retries.current.started(key);
          setRefused((before) => new Map([...before, [key, why]]));
        }
        // The bar comes back with it.
        setHandled(
          (before) => new Set([...before].filter((other) => other !== key)),
        );
        // Once is enough while nobody asked.
        if (asked || first || !again)
          store.getState().showToast({
            message: `${s.couldntSend}: ${why}${again && !asked ? ` ${s.triesAgain}` : ""}`,
            tone: "error",
          });
      },
    );
  };

  // What's due goes out.
  useEffect(() => {
    const device = deviceIdOf(store);
    for (const entry of entries) {
      if (
        entry.scheduling === "drafts" &&
        isDue(entry.message, now, device) &&
        retries.current.due(keyOf(entry), now)
      )
        send(entry);
    }
    // `send` only reads the store and stable services.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, now]);

  const missed = entries.filter(
    (entry) =>
      entry.scheduling === "drafts" &&
      (isMissed(entry.message.sendAt, now) || refused.has(keyOf(entry))) &&
      !handled.has(keyOf(entry)),
  );
  const [first] = missed;
  const bar =
    "flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100";
  const plain =
    "rounded-md px-3 py-1 hover:bg-amber-100 dark:hover:bg-amber-900 pointer-coarse:min-h-11";
  const [uncertain] = unconfirmed;
  const uncertainBar = uncertain !== undefined && (
    <div role="status" className={bar}>
      <span className="min-w-0 flex-1 basis-60">
        {s.unconfirmed(uncertain)}
      </span>
      <button
        type="button"
        onClick={() => {
          setUnconfirmed((before) => before.slice(1));
        }}
        className={plain}
      >
        {s.gotIt}
      </button>
    </div>
  );
  if (!first) return uncertainBar;
  const why = missed.length === 1 ? refused.get(keyOf(first)) : undefined;

  const open = () => {
    const combined =
      accounts.length >= ALL_INBOXES_FROM &&
      missed.some((entry) => entry.accountId !== first.accountId);
    router.navigate(
      combined
        ? {
            accountId: first.accountId,
            mailboxId: first.mailboxId,
            unified: true,
            combined: "scheduled",
          }
        : {
            accountId: first.accountId,
            mailboxId: first.mailboxId,
            messageId: first.message.id,
          },
    );
  };

  return (
    <>
      {uncertainBar}
      <div role="status" className={bar}>
        <span className="min-w-0 flex-1">
          {s.missed(
            missed.length,
            formatSendAt(first.message.sendAt, { locale: t.locale }),
          )}
          {why && `: ${why}`}
        </span>
        <button
          type="button"
          onClick={() => {
            setHandled((before) => new Set([...before, ...missed.map(keyOf)]));
            for (const entry of missed) send(entry, true);
          }}
          className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700 pointer-coarse:min-h-11"
        >
          {s.sendNow}
        </button>
        <button type="button" onClick={open} className={plain}>
          {s.open}
        </button>
        <button
          type="button"
          onClick={() => {
            setHandled((before) => new Set([...before, ...missed.map(keyOf)]));
          }}
          className={plain}
        >
          {s.dismiss}
        </button>
      </div>
    </>
  );
}
