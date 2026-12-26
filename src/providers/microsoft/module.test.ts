import { describe, expect, it } from "vitest";
import { StaticAuthSession } from "../../auth/staticSession";
import type { NativeAccount } from "../../auth/native/bridge";
import { PERSONAL_TENANT_ID } from "../../auth/microsoft/msal";
import { asAccountId } from "../../core/ids";
import type { Account } from "../../core/model";
import { MemoryStorage } from "../../test/memoryStorage";
import { createMicrosoftModule, PERSONAL_ACCOUNTS_KEY } from "./module";

const MB = 1024 * 1024;

const account = (email: string): Account => ({
  id: asAccountId(`microsoft:${email}`),
  type: "microsoft",
  email,
});

/** What tells a personal account from a work one: its attachment limit. */
function limits(settings: Storage, kept: readonly NativeAccount[] = []) {
  const module = createMicrosoftModule({
    clientId: "client",
    sessionStorage: new MemoryStorage(),
    settings,
    ...(kept.length > 0
      ? {
          native: {
            bridge: {
              connect: () => Promise.reject(new Error("unused")),
              signIn: () => Promise.reject(new Error("unused")),
              token: () => Promise.reject(new Error("unused")),
              signOut: () => Promise.resolve(),
            },
            client: { id: "client" },
            accounts: new Map(kept.map((known) => [known.key, known])),
          },
        }
      : {}),
  });
  return (email: string) =>
    module.createProvider(account(email), new StaticAuthSession()).capabilities
      .maxAttachmentBytes;
}

describe("Microsoft accounts", () => {
  it("knows a personal account by its address or by what its sign-in said", () => {
    const settings = new MemoryStorage();
    const kept = (email: string, tenant: string): NativeAccount => ({
      key: `microsoft:${email}`,
      email,
      tenant,
      scopes: [],
    });
    const inApp = limits(settings, [
      kept("me@family.example", PERSONAL_TENANT_ID),
      kept("max@contoso.com", "contoso"),
    ]);
    expect(inApp("me@family.example")).toBe(20 * MB);
    expect(inApp("max@contoso.com")).toBe(25 * MB);
    expect(inApp("anna@outlook.com")).toBe(20 * MB);

    // Remembered for the next start.
    const next = limits(settings);
    expect(next("me@family.example")).toBe(20 * MB);
    expect(next("max@contoso.com")).toBe(25 * MB);

    // The address belongs to a work account now.
    limits(settings, [kept("me@family.example", "family")]);
    expect(settings.getItem(PERSONAL_ACCOUNTS_KEY)).toBe("[]");
  });
});
