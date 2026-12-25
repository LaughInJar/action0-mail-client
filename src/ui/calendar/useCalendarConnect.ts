import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type {
  CalendarServerInfo,
  CalendarServerSetup,
} from "../../accounts/calendarServer";
import {
  isMailServerError,
  type MailServerCertificate,
  type MailServerError,
} from "../../accounts/mailServer";
import { useCalendarServers } from "../../data/calendarServers";
import { queryKeys } from "../../data/keys";
import { useT, type I18n } from "../../i18n/context";
import { errorMessage } from "../common/errorMessage";

/** What only the user can decide before the login goes to a calendar server. */
export type ConnectQuestion =
  /** The system doesn't trust its certificate. */
  | {
      readonly kind: "certificate";
      readonly certificate: MailServerCertificate;
    }
  /** The server leads to one on another domain. */
  | { readonly kind: "elsewhere"; readonly from: string; readonly host: string }
  /** The typed address starts with `http://`. */
  | { readonly kind: "insecure"; readonly host: string };

/**
 * Connecting a calendar server: signs in with the setup, and where the user
 * has to decide something first, asks (`question`, shown by
 * `ConnectQuestionStep`) and tries again once they agree.
 */
export function useCalendarConnect(
  onConnected: (info: CalendarServerInfo) => void | Promise<void>,
) {
  const t = useT();
  const sources = useCalendarServers();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** The open question, and the setup to go on with if the answer is yes. */
  const [asked, setAsked] = useState<{
    readonly question: ConnectQuestion;
    readonly agreed: CalendarServerSetup;
  }>();

  const connect = async (setup: CalendarServerSetup) => {
    if (!sources) return;
    setError(undefined);
    if (/^http:/i.test(setup.url) && !setup.insecure) {
      setAsked({
        question: { kind: "insecure", host: hostOf(setup.url) },
        agreed: { ...setup, insecure: true },
      });
      return;
    }
    setBusy(true);
    try {
      const info = await sources.servers.connect(setup);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.calendars(info.key),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.calendarEvents(info.key),
        }),
      ]);
      setAsked(undefined);
      await onConnected(info);
    } catch (cause) {
      const next = decision(cause, setup);
      setAsked(next);
      if (!next) setError(errorText(cause, t, hostOf(setup.url)));
    } finally {
      setBusy(false);
    }
  };

  return {
    connect,
    busy,
    error,
    clearError: () => {
      setError(undefined);
    },
    question: asked?.question,
    agree: () => {
      if (asked) void connect(asked.agreed);
    },
    decline: () => {
      setAsked(undefined);
    },
  };
}

/** What to ask after a failure, if the user can do something about it. */
function decision(cause: unknown, setup: CalendarServerSetup) {
  if (!isMailServerError(cause)) return undefined;
  const { kind, certificate, host } = cause;
  if (kind === "untrusted" && certificate)
    return {
      question: { kind: "certificate", certificate } as const,
      agreed: { ...setup, trust: certificate.sha256 },
    };
  if (kind === "elsewhere" && host && !setup.hosts?.includes(host))
    return {
      question: { kind: "elsewhere", from: hostOf(setup.url), host } as const,
      agreed: { ...setup, hosts: [...(setup.hosts ?? []), host] },
    };
  return undefined;
}

/** A typed address with `https://` if it has no scheme. */
export function withScheme(url: string): string {
  const trimmed = url.trim();
  return /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** The host (and port) of an address, or the address if it isn't one. */
export function hostOf(url: string): string {
  try {
    return new URL(withScheme(url)).host;
  } catch {
    return url;
  }
}

/** What went wrong while connecting, in words. */
function errorText(cause: unknown, t: I18n, host: string): string {
  const e = t.calendar.server.errors;
  if (!isMailServerError(cause)) return errorMessage(cause, t);
  const failure: MailServerError = cause;
  switch (failure.kind) {
    case "auth":
    case "oauth":
      return e.auth;
    case "notFound":
      return e.notFound;
    case "unreachable":
      return e.unreachable(host);
    case "tls":
    case "untrusted":
      return e.tls(host);
    case "elsewhere":
    case "exists":
    case "rejected":
    case "unconfirmed":
    case "changed":
    case "server":
    case "tooBig":
      return e.server(failure.message);
  }
}
