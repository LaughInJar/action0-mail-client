import type { ProviderModule } from "../../accounts/types";
import type { AuthSession, ScopedSession } from "../../auth/types";
import { GoogleAuthSession } from "../../auth/google/GoogleAuthSession";
import { loadGis, peekGis } from "../../auth/google/gis";
import { requestGoogleToken } from "../../auth/google/tokenRequest";
import { sessionTokenStore } from "../../auth/google/tokenStore";
import type { NativeSignIn } from "../../auth/native/bridge";
import {
  connectNative,
  NativeAuthSession,
} from "../../auth/native/NativeAuthSession";
import { StaticAuthSession } from "../../auth/staticSession";
import { asAccountId } from "../../core/ids";
import type { Account } from "../../core/model";
import {
  CALENDAR_API_BASE,
  CALENDAR_SCOPES,
  GoogleCalendarProvider,
} from "./calendar";
import {
  CONTACTS_READ_SCOPE,
  CONTACTS_WRITE_SCOPE,
  GoogleContactsProvider,
  OTHER_CONTACTS_SCOPE,
} from "./contacts";
import { DRIVE_API_BASE, DRIVE_SCOPE, GoogleDrive } from "./drive";
import { GmailFilterProvider, SETTINGS_SCOPE } from "./filters";
import { GmailHttp, PEOPLE_API_BASE } from "./http";
import { GmailProvider } from "./GmailProvider";
import type { GmailProfile } from "./types";

/**
 * Full access to the mailbox. Needed for permanent deletion ("Delete
 * forever", "Empty Trash"); everything else would work with `gmail.modify`.
 * Tokens with a narrower scope count as expired and ask for a reconnect.
 */
export const GMAIL_SCOPE = "https://mail.google.com/";

/**
 * Read-only access to contacts and "other contacts" (people you've written
 * to), for address suggestions. Optional: users may decline them.
 */
export const CONTACTS_SCOPES = `${CONTACTS_READ_SCOPE} ${OTHER_CONTACTS_SCOPE}`;

/** Changing contacts: asked for on the first change, so nobody reconnects. */
export { CONTACTS_WRITE_SCOPE };

/**
 * Changing Gmail settings (signatures, filters, the vacation responder).
 * Optional: declined, they are read-only.
 */
export { SETTINGS_SCOPE };

/** Permissions that are asked for but may be declined. */
const OPTIONAL_SCOPES = `${CONTACTS_SCOPES} ${SETTINGS_SCOPE}`;

/**
 * What the apps ask for when connecting. Scopes asked for later (the
 * contacts write scope, Drive for events' files) go through `requestScopes`,
 * a new sign-in.
 */
const NATIVE_SCOPES = [
  GMAIL_SCOPE,
  ...OPTIONAL_SCOPES.split(" "),
  ...CALENDAR_SCOPES,
  "openid",
  "email",
];

/** Configuration of the Gmail provider module. */
export interface GmailModuleOptions {
  /** OAuth client ID of type "Web application". */
  readonly clientId: string;
  /** Where tokens live between reloads (sessionStorage). */
  readonly tokenStorage: Storage | undefined;
  /** Desktop app: sign in natively (system browser) instead of with GIS. */
  readonly native?: NativeSignIn;
  /** Makes the network requests (the desktop app's own); `fetch` if absent. */
  readonly fetch?: typeof fetch;
}

/** Wires Google sign-in and the Gmail provider into the account registry. */
export function createGmailModule({
  clientId,
  tokenStorage,
  native,
  fetch,
}: GmailModuleOptions): ProviderModule {
  const net = fetch ? { fetch } : {};
  if (native) return gmailModule(nativeSignIn(native), net);

  // Load GIS early so sign-in can open its popup inside the click handler.
  loadGis().catch(() => {
    // Reported again (with UI) when the user tries to sign in.
  });

  // The token response doesn't say whose token it is; ask Gmail.
  const identify = async (accessToken: string) => {
    const auth = new StaticAuthSession("signed-in", accessToken);
    const http = new GmailHttp({ auth, ...net });
    return (await http.get<GmailProfile>("profile")).emailAddress;
  };

  const sessionFor = (account: Account) =>
    new GoogleAuthSession({
      clientId,
      scope: GMAIL_SCOPE,
      optionalScope: OPTIONAL_SCOPES,
      onDemandScopes: [...CALENDAR_SCOPES, CONTACTS_WRITE_SCOPE, DRIVE_SCOPE],
      loginHint: account.email,
      identify,
      tokenStore: sessionTokenStore(account.id, tokenStorage),
    });

  return gmailModule(
    {
      prepare: async () => {
        await loadGis();
      },

      async connect() {
        const ready = peekGis();
        const token = await requestGoogleToken(ready ?? (await loadGis()), {
          clientId,
          // New accounts are asked for calendar access too (it can be unticked).
          scope: `${GMAIL_SCOPE} ${OPTIONAL_SCOPES} ${CALENDAR_SCOPES.join(" ")}`,
          required: GMAIL_SCOPE,
          prompt: "select_account",
        });

        const email = await identify(token.accessToken);
        const account: Account = {
          id: asAccountId(`gmail:${email.toLowerCase()}`),
          type: "gmail",
          email,
        };
        sessionTokenStore(account.id, tokenStorage).save(token);
        return { account, auth: sessionFor(account) };
      },

      restore: sessionFor,
    },
    net,
  );
}

/** How the Gmail module signs accounts in. */
type GoogleSignIn = Pick<ProviderModule, "connect" | "restore"> &
  Partial<Pick<ProviderModule, "prepare">>;

/** Signing in through the system browser (desktop app). */
function nativeSignIn(native: NativeSignIn): GoogleSignIn {
  const request = {
    provider: "google",
    client: native.client,
    scopes: NATIVE_SCOPES,
    required: [GMAIL_SCOPE],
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
      providerName: "Google",
    });
  return {
    async connect() {
      const signedIn = await connectNative(
        native.bridge,
        { ...request, prompt: "select_account" },
        "Google",
      );
      const account: Account = {
        id: asAccountId(signedIn.key),
        type: "gmail",
        email: signedIn.email,
      };
      return { account, auth: sessionFor(account, signedIn.scopes) };
    },
    restore: (account) => sessionFor(account),
  };
}

/** The Gmail module around a way of signing in. */
function gmailModule(
  signIn: GoogleSignIn,
  net: { readonly fetch?: typeof fetch },
): ProviderModule {
  return {
    type: "gmail",
    label: "Google / Gmail",
    ...signIn,

    createCalendar: (_account, auth) => {
      const session = auth as AuthSession & ScopedSession;
      return new GoogleCalendarProvider(
        new GmailHttp({
          auth,
          baseUrl: CALENDAR_API_BASE,
          service: "Google Calendar",
          ...net,
        }),
        session,
        new GoogleDrive(
          new GmailHttp({
            auth,
            baseUrl: DRIVE_API_BASE,
            service: "Google Drive",
            ...net,
          }),
          session,
        ),
      );
    },

    createFilters: (_account, auth) =>
      new GmailFilterProvider(
        new GmailHttp({ auth, ...net }),
        auth as AuthSession & ScopedSession,
      ),

    createContacts: (_account, auth) =>
      new GoogleContactsProvider(
        new GmailHttp({
          auth,
          baseUrl: PEOPLE_API_BASE,
          service: "Google Contacts",
          ...net,
        }),
        auth as AuthSession & ScopedSession,
        net,
      ),

    createProvider: (_account, auth) =>
      new GmailProvider(new GmailHttp({ auth, ...net }), {
        people: new GmailHttp({
          auth,
          baseUrl: PEOPLE_API_BASE,
          service: "Google Contacts",
          ...net,
        }),
        ...net,
      }),
  };
}
