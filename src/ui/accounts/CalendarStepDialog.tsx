import { useEffect, useId, useRef, useState } from "react";
import { useAccounts, useMailServerAccounts } from "../../accounts/context";
import type { AccountHandle } from "../../accounts/types";
import { useCalendarServers } from "../../data/calendarServers";
import { useT } from "../../i18n/context";
import { useUi, useUiStore } from "../../state/context";
import { ConnectQuestionStep } from "../calendar/ConnectQuestionStep";
import { hostOf, useCalendarConnect } from "../calendar/useCalendarConnect";
import { Sheet } from "../common/Sheet";
import {
  ErrorNote,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  StepFrame,
} from "./wizardParts";

/**
 * After a mail server account was added: offers to show its calendars and
 * contacts too. A dialog of its own, over the account's Inbox, so the
 * account is there whatever happens to the question.
 */
export function CalendarStepDialog() {
  const accountId = useUi((state) => state.calendarStep);
  const handle = useAccounts().find(({ account }) => account.id === accountId);
  if (!handle) return null;
  return <CalendarStep key={handle.account.id} handle={handle} />;
}

/**
 * The account's calendar server is looked for, without signing in anywhere.
 * If one is found, the user decides whether its calendars show, and only
 * then the mail login goes there. Nothing found: the dialog closes (they
 * can be set up later in the calendar).
 */
function CalendarStep({ handle }: { readonly handle: AccountHandle }) {
  const t = useT();
  const c = t.calendar.calendarStep;
  const store = useUiStore();
  const sources = useCalendarServers();
  const mailServers = useMailServerAccounts();
  const titleId = useId();
  /** The server's address, once it's found. */
  const [url, setUrl] = useState<string>();
  /** Closed: nothing that's still on its way counts any more. */
  const closed = useRef(false);
  const { id: key, email } = handle.account;

  const close = () => {
    closed.current = true;
    store.getState().setCalendarStep(null);
  };
  const { connect, busy, error, question, agree, decline } = useCalendarConnect(
    async (info) => {
      // Closed while it connected: not wanted.
      if (closed.current) {
        await sources?.servers.remove(info.key);
        return;
      }
      close();
      store.getState().showToast({
        message: t.calendar.server.connected(email),
        tone: "info",
      });
    },
  );

  useEffect(() => {
    if (!sources) return;
    const run = { stopped: false };
    void (async () => {
      const info = await mailServers?.info(key).catch(() => undefined);
      const found = await sources.servers
        .discover(email, info?.settings.imap.host)
        .catch(() => undefined);
      if (run.stopped) return;
      if (found) setUrl(found.url);
      else store.getState().setCalendarStep(null);
    })();
    return () => {
      run.stopped = true;
    };
  }, [sources, mailServers, store, key, email]);

  return (
    <Sheet labelledBy={titleId} onEscape={close} size="lg">
      <div className="min-h-0 overflow-y-auto overscroll-contain p-5">
        {question ? (
          <ConnectQuestionStep
            titleId={titleId}
            question={question}
            busy={busy}
            onAgree={agree}
            onDecline={decline}
          />
        ) : (
          <StepFrame titleId={titleId} title={email}>
            {url === undefined ? (
              <p
                className="text-sm text-zinc-600 dark:text-zinc-400"
                role="status"
              >
                {c.looking}
              </p>
            ) : (
              <>
                <p className="text-sm">{c.found(hostOf(url))}</p>
                <ErrorNote message={error} />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void connect({ key, url, login: { sameAsMail: true } });
                  }}
                  className={PRIMARY_BUTTON}
                >
                  {busy ? t.calendar.server.connecting : c.show}
                </button>
              </>
            )}
            <button type="button" onClick={close} className={SECONDARY_BUTTON}>
              {c.notNow}
            </button>
          </StepFrame>
        )}
      </div>
    </Sheet>
  );
}
