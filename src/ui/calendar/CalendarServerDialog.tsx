import { useEffect, useId, useState, type SubmitEvent } from "react";
import { useMailServerAccounts } from "../../accounts/context";
import type { CalendarServerCandidate } from "../../accounts/calendarServer";
import type { CalendarSource } from "../../data/calendar";
import { useCalendarServers } from "../../data/calendarServers";
import { useT } from "../../i18n/context";
import { useUiStore } from "../../state/context";
import { ExternalLink } from "../accounts/wizardParts";
import { errorMessage } from "../common/errorMessage";
import { Sheet } from "../common/Sheet";
import { ConnectQuestionStep } from "./ConnectQuestionStep";
import { hostOf, useCalendarConnect, withScheme } from "./useCalendarConnect";

const FIELD =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 pointer-coarse:min-h-11";
const LINK_BUTTON =
  "rounded-md px-2 py-1 text-sm text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-500/15 pointer-coarse:min-h-11";

/**
 * Sets up a calendar server (CalDAV): a mail account's (found from its
 * address, with the mail login or another), or a calendar-only one; also
 * changes a connected one. The login goes out only with Connect, which
 * checks it and finds the calendars, and asks first where the user has to
 * decide (a certificate, another domain, no encryption).
 */
export function CalendarServerDialog({
  source,
  onClose,
}: {
  /** A mail account's calendars, or a calendar-only server to change; absent to add one. */
  source?: CalendarSource;
  onClose: () => void;
}) {
  const t = useT();
  const s = t.calendar.server;
  const sources = useCalendarServers();
  const mailServers = useMailServerAccounts();
  const store = useUiStore();
  const titleId = useId();
  const urlId = useId();
  const nameId = useId();
  const userId = useId();
  const passwordId = useId();
  const existing = source?.server;
  const forAccount = source?.kind === "account";
  /** The server found for the account; `null` if there's none, undefined while looking. */
  const [found, setFound] = useState<
    CalendarServerCandidate | null | undefined
  >(forAccount && !existing ? undefined : null);
  const [url, setUrl] = useState(existing?.home ?? "");
  const [name, setName] = useState(existing?.label ?? "");
  const [sameLogin, setSameLogin] = useState(
    forAccount && (existing?.sameAsMail ?? true),
  );
  const [username, setUsername] = useState(existing?.username ?? "");
  const [password, setPassword] = useState("");
  /** What went wrong apart from connecting. */
  const [failure, setFailure] = useState<string>();
  const connection = useCalendarConnect((info) => {
    store.getState().showToast({
      message: info.contacts
        ? s.connectedWithContacts(info.label)
        : s.connected(info.label),
      tone: "info",
    });
    onClose();
  });
  const { busy, question } = connection;
  const error = connection.error ?? failure;

  // A mail account's server is looked for right away.
  const address = forAccount ? source.label : undefined;
  const accountId = source?.accountId;
  useEffect(() => {
    if (!sources || !address || existing) return;
    const run = { cancelled: false };
    void (async () => {
      const info = accountId ? await mailServers?.info(accountId) : undefined;
      const server = await sources.servers
        .discover(address, info?.settings.imap.host)
        .catch(() => undefined);
      if (run.cancelled) return;
      setFound(server ?? null);
      setUrl((current) => current || (server?.url ?? ""));
    })();
    return () => {
      run.cancelled = true;
    };
  }, [sources, address, accountId, existing, mailServers]);

  if (!sources) return null;
  const appPasswordUrl = found?.appPasswordUrl;
  const label = forAccount ? source.label : name.trim() || hostOf(url);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFailure(undefined);
    void connection.connect({
      ...(forAccount && accountId ? { key: accountId } : {}),
      ...(source?.kind === "caldav" ? { key: source.key } : {}),
      ...(forAccount ? {} : { label }),
      url: withScheme(url),
      login: sameLogin
        ? { sameAsMail: true }
        : { username: username.trim(), password },
    });
  };

  const confirmRemove = () => {
    if (!existing) return;
    onClose();
    store.getState().setConfirm({
      title: forAccount
        ? s.disconnectTitle(existing.label)
        : s.removeTitle(existing.label),
      message: s.removeMessage,
      confirmLabel: forAccount ? s.disconnect : t.calendar.remove,
      action: {
        kind: "remove-calendar-server",
        key: existing.key,
        name: existing.label,
      },
    });
  };

  const forgetCertificate = () => {
    if (!existing) return;
    sources.servers.forgetCertificate(existing.key).then(
      () => {
        store
          .getState()
          .showToast({ message: s.certificateForgotten, tone: "info" });
        onClose();
      },
      (cause: unknown) => {
        setFailure(errorMessage(cause, t));
      },
    );
  };

  const title = forAccount
    ? s.titleAccount(source.label)
    : existing
      ? s.titleEdit(existing.label)
      : s.titleNew;

  return (
    <Sheet labelledBy={titleId} onEscape={onClose}>
      {question ? (
        <div className="overflow-y-auto p-4">
          <ConnectQuestionStep
            titleId={titleId}
            question={question}
            busy={busy}
            onAgree={connection.agree}
            onDecline={connection.decline}
          />
        </div>
      ) : (
        <form onSubmit={submit} className="flex min-h-0 flex-col" noValidate>
          <div className="space-y-4 overflow-y-auto p-4">
            <h2 id={titleId} className="text-base font-semibold">
              {title}
            </h2>
            {found === undefined ? (
              <p className="text-sm text-zinc-500" role="status">
                {s.looking}
              </p>
            ) : (
              forAccount &&
              !existing && (
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  {found
                    ? s.found(found.providerName ?? hostOf(found.url))
                    : s.notFound}
                </p>
              )
            )}
            {!forAccount && (
              <div className="space-y-1">
                <label htmlFor={nameId} className="text-sm font-medium">
                  {s.name}
                </label>
                <input
                  id={nameId}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  autoComplete="off"
                  className={FIELD}
                />
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor={urlId} className="text-sm font-medium">
                {s.url}
              </label>
              <input
                id={urlId}
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  connection.clearError();
                  setFailure(undefined);
                }}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                {...(forAccount ? {} : { "data-initial-focus": "" })}
                className={`${FIELD} font-mono`}
              />
              <p className="text-xs text-zinc-500">{s.urlHint}</p>
            </div>
            {forAccount && (
              <fieldset className="space-y-1">
                <legend className="sr-only">{s.username}</legend>
                {[true, false].map((same) => (
                  <label
                    key={String(same)}
                    className="flex cursor-pointer items-center gap-2.5 text-sm pointer-coarse:min-h-11"
                  >
                    <input
                      type="radio"
                      name="calendar-login"
                      checked={sameLogin === same}
                      onChange={() => {
                        setSameLogin(same);
                      }}
                      className="size-4 accent-blue-600"
                    />
                    {same ? s.sameLogin : s.otherLogin}
                  </label>
                ))}
              </fieldset>
            )}
            {!sameLogin && (
              <>
                <div className="space-y-1">
                  <label htmlFor={userId} className="text-sm font-medium">
                    {s.username}
                  </label>
                  <input
                    id={userId}
                    value={username}
                    onChange={(event) => {
                      setUsername(event.target.value);
                    }}
                    autoComplete="username"
                    spellCheck={false}
                    className={FIELD}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={passwordId} className="text-sm font-medium">
                    {s.password}
                  </label>
                  <input
                    id={passwordId}
                    type="password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                    }}
                    autoComplete="current-password"
                    className={FIELD}
                  />
                  {existing && !existing.sameAsMail && !password && (
                    <p className="text-xs text-zinc-500">{s.passwordAgain}</p>
                  )}
                  {appPasswordUrl && (
                    <p className="text-xs">
                      <ExternalLink href={appPasswordUrl}>
                        {s.appPassword}
                      </ExternalLink>
                    </p>
                  )}
                </div>
              </>
            )}
            {error && (
              <p
                role="alert"
                className="text-sm text-red-700 dark:text-red-400"
              >
                {error}
              </p>
            )}
            {existing && (
              <div className="flex flex-wrap gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={confirmRemove}
                  className={LINK_BUTTON}
                >
                  {forAccount ? s.disconnect : t.calendar.remove}
                </button>
                {existing.pinned && (
                  <button
                    type="button"
                    onClick={forgetCertificate}
                    className={LINK_BUTTON}
                  >
                    {s.forgetCertificate}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={
                busy ||
                found === undefined ||
                !url.trim() ||
                (!sameLogin && (!username.trim() || !password))
              }
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 pointer-coarse:min-h-11"
            >
              {busy ? s.connecting : s.connect}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
