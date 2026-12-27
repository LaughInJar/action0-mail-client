/** What the desktop and Android platforms share. */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { AiBackend } from "../../ai/backend";
import type { MailServerAccountInfo } from "../../accounts/mailServer";
import type { NativeAccount, NativeAuthBridge } from "../../auth/native/bridge";
import type { CaldavBridge } from "../../providers/caldav/bridge";
import type { ImapBridge } from "../../providers/imap/bridge";
import type { SieveBridge } from "../../providers/sieve/bridge";
import type { Platform, VaultControls, VaultState } from "../types";
import type { Invoke } from "./nativeFetch";

/** What the composition root gets from a native app. */
export interface NativeStart {
  readonly platform: Platform;
  /** Network requests through the native side (no CORS). */
  readonly fetch: typeof fetch;
  readonly auth: NativeAuthBridge;
  /** Accounts signed in at earlier starts, by account id. */
  readonly accounts: ReadonlyMap<string, NativeAccount>;
  /** The AI assistant's keys and requests, kept and made natively. */
  readonly ai: AiBackend;
  /** IMAP/SMTP accounts: the bridge, and the accounts kept from earlier starts. */
  readonly imap: {
    readonly bridge: ImapBridge;
    readonly accounts: ReadonlyMap<string, MailServerAccountInfo>;
  };
  /** Calendar servers (CalDAV): logins kept and requests made natively. */
  readonly caldav: CaldavBridge;
  /** Mail server accounts' filters (ManageSieve), reached natively. */
  readonly sieve: SieveBridge;
}

/** Tauri's `invoke`, with request headers. */
export const invoke: Invoke = (command, args, options) =>
  tauriInvoke(
    command,
    args,
    options?.headers ? { headers: options.headers } : undefined,
  );

/**
 * An `invoke` whose raw bytes go as `{ base64 }`: on Android the web view
 * can't pass bytes to the native side (see `src-tauri/src/body.rs`).
 */
export function withBase64Bodies(invoke: Invoke): Invoke {
  return async (command, args, options) =>
    invoke(
      command,
      args instanceof ArrayBuffer || ArrayBuffer.isView(args)
        ? { base64: await base64Of(args) }
        : args,
      options,
    );
}

/** Read by the browser in the background: big files don't hold up the app. */
function base64Of(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      // `data:application/octet-stream;base64,…`
      const url = reader.result as string;
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error("The content couldn't be read."));
    };
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
}

/** What a command failed with (often just a text) as an `Error`. */
export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** The vault with the kept sign-ins, as it is at the start. */
export async function startVault(call: Invoke): Promise<VaultControls> {
  const state = await call<VaultState>("vault_state").catch(() => ({
    locked: false,
    waiting: false,
  }));
  return {
    state,
    unlock: (quiet) => call("vault_unlock", { quiet }),
    restart: () => {
      window.location.reload();
    },
  };
}

/**
 * Things that arrive before anyone listens (a `mailto:` link that started
 * the app) wait for the first listener.
 */
export function waiting<T>(): {
  readonly emit: (value: T) => void;
  readonly subscribe: (listener: (value: T) => void) => () => void;
} {
  const queue: T[] = [];
  const listeners = new Set<(value: T) => void>();
  return {
    emit: (value) => {
      if (listeners.size === 0) queue.push(value);
      for (const listener of [...listeners]) listener(value);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      for (const value of queue.splice(0)) listener(value);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * What a click on a link does in a native app: web addresses open in the
 * browser, `mailto:` links in a new mail, phone numbers in whatever calls
 * them; anything else isn't followed.
 * True if it was handled (links of the app itself aren't).
 */
export function linkFollower(
  openExternal: (url: string) => void,
  compose: (mailto: string) => void,
): (href: string) => boolean {
  return (href) => {
    let url: URL;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return true;
    }
    if (url.origin === window.location.origin) return false;
    if (["https:", "http:", "tel:"].includes(url.protocol))
      openExternal(url.href);
    else if (url.protocol === "mailto:") compose(url.href);
    // Anything else (file:, javascript:, other apps) isn't followed.
    return true;
  };
}

/** Links of the app itself (target=_blank) would open nothing in a web view. */
export function catchLinks(followLink: (href: string) => boolean): void {
  document.addEventListener(
    "click",
    (event) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (link && !event.defaultPrevented && followLink(link.href))
        event.preventDefault();
    },
    true,
  );
}

/** A file for the native side: raw bytes, its name and type in headers. */
export async function fileRequest(
  blob: Blob,
  name: string,
  type = blob.type,
): Promise<[ArrayBuffer, { headers: Record<string, string> }]> {
  return [
    await blob.arrayBuffer(),
    {
      headers: {
        "x-a0-name": encodeURIComponent(name),
        "x-a0-type": encodeURIComponent(type),
      },
    },
  ];
}
