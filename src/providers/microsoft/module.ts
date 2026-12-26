import type { ProviderModule } from "../../accounts/types";
import type { NativeSignIn } from "../../auth/native/bridge";
import {
  connectNative,
  NativeAuthSession,
} from "../../auth/native/NativeAuthSession";
import type { AuthSession, ScopedSession } from "../../auth/types";
import {
  MicrosoftAuthSession,
  sessionAccountStore,
} from "../../auth/microsoft/MicrosoftAuthSession";
import {
  CALENDAR_SCOPES,
  CONTACTS_SCOPES,
  GRAPH_SCOPES,
  msalLoader,
  PERSONAL_TENANT_ID,
  signInError,
} from "../../auth/microsoft/msal";
import type { MailErrorReason } from "../../core/errors";
import { asAccountId } from "../../core/ids";
import { readJson, writeJson } from "../../lib/storage";
import type { Account } from "../../core/model";
import { SenderStore } from "../senderStore";
import { GraphHttp } from "./http";
import { GraphCalendarProvider } from "./calendar";
import { GraphContactsProvider } from "./contacts";
import { GraphFilterProvider } from "./filters";
import { GraphProvider } from "./GraphProvider";

/** Configuration of the Microsoft provider module. */
export interface MicrosoftModuleOptions {
  /** Application (client) ID of the Entra app registration (SPA). */
  readonly clientId: string;
  /** Where MSAL's account hints live between reloads (sessionStorage). */
  readonly sessionStorage: Storage | undefined;
  /** Where settings live (localStorage): From addresses and signatures of Microsoft accounts. */
  readonly settings: Storage | undefined;
  /** Desktop app: sign in natively (system browser) instead of with MSAL. */
  readonly native?: NativeSignIn;
  /** Makes the network requests (the desktop app's own); `fetch` if absent. */
  readonly fetch?: typeof fetch;
}

/** Everything the desktop app asks for at once. */
const NATIVE_SCOPES = [
  ...GRAPH_SCOPES,
  ...CALENDAR_SCOPES,
  ...CONTACTS_SCOPES,
  "openid",
  "profile",
];

/**
 * What the calendar and the contacts need of a session: tokens for their
 * own scopes, and consent to them.
 */
type ScopedTokenSession = AuthSession &
  ScopedSession & {
    readonly loginHint: string;
    tokenFor(
      scopes: readonly string[],
      reason?: MailErrorReason,
      rejected?: string,
    ): Promise<string>;
  };

/** localStorage key of the accounts known to be personal ones. */
export const PERSONAL_ACCOUNTS_KEY = "a0.settings.microsoftPersonal";

/**
 * Which accounts are personal ones (Outlook.com): only their sign-in says
 * so, and they may have any address. Remembered for the next start.
 */
class PersonalAccounts {
  readonly #storage: Storage | undefined;
  readonly #ids: Set<string>;

  constructor(storage: Storage | undefined) {
    this.#storage = storage;
    const kept = readJson(storage, PERSONAL_ACCOUNTS_KEY);
    this.#ids = new Set(
      Array.isArray(kept)
        ? kept.filter((id): id is string => typeof id === "string")
        : [],
    );
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  /** Learns an account's tenant; undefined forgets the account. */
  note(id: string, tenantId: string | null | undefined): void {
    const personal = tenantId === PERSONAL_TENANT_ID;
    if (personal === this.#ids.has(id)) return;
    if (personal) this.#ids.add(id);
    else this.#ids.delete(id);
    writeJson(this.#storage, PERSONAL_ACCOUNTS_KEY, [...this.#ids]);
  }
}

/** Wires Microsoft sign-in (MSAL) and the Graph provider into the account registry. */
export function createMicrosoftModule({
  clientId,
  sessionStorage,
  settings,
  native,
  fetch,
}: MicrosoftModuleOptions): ProviderModule {
  const net = fetch ? { fetch } : {};
  /** Personal accounts, by account id (their attachment limit is lower). */
  const personal = new PersonalAccounts(settings);
  const isPersonal = (account: Account) =>
    personal.has(account.id) ||
    /@(outlook|hotmail|live|msn)\.[a-z.]+$/i.test(account.email);
  const parts = {
    createCalendar: (account: Account, auth: AuthSession) => {
      const session = auth as ScopedTokenSession;
      return new GraphCalendarProvider(
        new GraphHttp({
          auth,
          token: (rejected) =>
            session.tokenFor(CALENDAR_SCOPES, "calendarAccessNeeded", rejected),
          ...net,
        }),
        session,
        {
          personal: isPersonal(account),
          mail: new GraphHttp({ auth, ...net }),
        },
      );
    },
    createProvider: (account: Account, auth: AuthSession) =>
      new GraphProvider(new GraphHttp({ auth, ...net }), {
        personal: isPersonal(account),
        senders: new SenderStore(settings, account.id),
        ...net,
      }),
    createFilters: (account: Account, auth: AuthSession) =>
      new GraphFilterProvider(new GraphHttp({ auth, ...net }), {
        personal: isPersonal(account),
      }),
    createContacts: (account: Account, auth: AuthSession) => {
      const session = auth as ScopedTokenSession;
      return new GraphContactsProvider(
        new GraphHttp({
          auth,
          token: (rejected) =>
            session.tokenFor(CONTACTS_SCOPES, "contactsAccessNeeded", rejected),
          ...net,
        }),
        session,
        { personal: isPersonal(account) },
      );
    },
  };
  if (native)
    return {
      type: "microsoft",
      label: "Microsoft / Outlook",
      ...nativeSignIn(native, clientId, personal),
      ...parts,
    };

  const msal = msalLoader(clientId);

  /** The latest session of each account, by address. */
  const sessions = new Map<string, MicrosoftAuthSession>();
  const sessionFor = (account: Account) => {
    const store = sessionAccountStore(account.id, sessionStorage);
    const session = new MicrosoftAuthSession({
      loginHint: account.email,
      msal,
      accountStore: {
        ...store,
        clear: () => {
          store.clear();
          personal.note(account.id, undefined);
        },
      },
      sessionOf: (email) => sessions.get(email.toLowerCase()),
      onTenant: (tenantId) => {
        personal.note(account.id, tenantId);
      },
    });
    sessions.set(account.email.toLowerCase(), session);
    return session;
  };

  return {
    type: "microsoft",
    label: "Microsoft / Outlook",

    prepare: async () => {
      await msal.load();
    },

    async connect() {
      // Open the popup synchronously when MSAL is ready, inside the click.
      const client = msal.peek() ?? (await msal.load());
      let result;
      try {
        result = await client.acquireTokenPopup({
          scopes: [...GRAPH_SCOPES],
          // New accounts consent to calendar and contacts access right away.
          extraScopesToConsent: [...CALENDAR_SCOPES, ...CONTACTS_SCOPES],
          prompt: "select_account",
        });
      } catch (error) {
        throw signInError(error);
      }

      // The sign-in name: what MSAL finds the account by, and the login hint.
      const email = result.account.username;
      const account: Account = {
        id: asAccountId(`microsoft:${email.toLowerCase()}`),
        type: "microsoft",
        email,
      };
      sessionAccountStore(account.id, sessionStorage).save(
        result.account.homeAccountId,
      );
      personal.note(account.id, result.account.tenantId);
      return { account, auth: sessionFor(account) };
    },

    restore: sessionFor,
    ...parts,
  };
}

/** Signing in through the system browser (desktop app). */
function nativeSignIn(
  native: NativeSignIn,
  clientId: string,
  personal: PersonalAccounts,
): Pick<ProviderModule, "connect" | "restore"> {
  const request = {
    provider: "microsoft",
    client: { id: clientId },
    scopes: NATIVE_SCOPES,
    required: ["Mail.ReadWrite", "Mail.Send"],
  } as const;
  const sessionFor = (
    account: Account,
    granted = native.accounts.get(account.id)?.scopes ?? [],
  ) =>
    new NativeAuthSession({
      ...request,
      bridge: native.bridge,
      key: account.id,
      loginHint: account.email,
      granted,
      providerName: "Microsoft",
    });
  for (const known of native.accounts.values())
    if (known.key.startsWith("microsoft:"))
      personal.note(known.key, known.tenant);
  return {
    async connect() {
      const signedIn = await connectNative(
        native.bridge,
        { ...request, prompt: "select_account" },
        "Microsoft",
      );
      const account: Account = {
        id: asAccountId(signedIn.key),
        type: "microsoft",
        email: signedIn.email,
      };
      personal.note(account.id, signedIn.tenant);
      return { account, auth: sessionFor(account, signedIn.scopes) };
    },
    restore: (account) => sessionFor(account),
  };
}
