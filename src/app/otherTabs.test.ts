import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountRegistry } from "../accounts/AccountRegistry";
import { ACCOUNTS_KEY, saveAccounts } from "../accounts/accountStorage";
import { asAccountId } from "../core/ids";
import { queryKeys } from "../data/keys";
import { createDemoModule, DEMO_ACCOUNT } from "../providers/fake/module";
import { signaturesKey } from "../providers/senderStore";
import { THEME_KEY } from "../state/theme";
import { createUiStore, UI_STATE_KEY } from "../state/uiStore";
import { createGoogleSetup, GOOGLE_CLIENT_ID_KEY } from "./googleSetup";
import { watchOtherTabs } from "./otherTabs";

/** This tab, and what another one stores in the same storage. */
function setup() {
  const storage = window.localStorage;
  const registry = new AccountRegistry({
    modules: [createDemoModule({ latencyMs: 0 })],
    storage,
  });
  const uiStore = createUiStore(storage);
  const queryClient = new QueryClient();
  const stop = watchOtherTabs({
    window,
    storage,
    registry,
    uiStore,
    queryClient,
    setups: [
      createGoogleSetup({
        registry,
        buildClientId: undefined,
        settings: storage,
        tokenStorage: undefined,
      }),
    ],
  });
  stops.push(stop);
  const changed = (key: string) => {
    window.dispatchEvent(
      new StorageEvent("storage", { key, storageArea: storage }),
    );
  };
  return { storage, registry, uiStore, queryClient, changed, stop };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  window.localStorage.clear();
});

describe("other tabs", () => {
  it("bring their accounts, settings, theme and client ID here at once", () => {
    const { storage, registry, uiStore, changed } = setup();
    saveAccounts(storage, [DEMO_ACCOUNT]);
    expect(registry.list()).toEqual([]);
    changed(ACCOUNTS_KEY);
    expect(registry.list().map((h) => h.account.id)).toEqual([DEMO_ACCOUNT.id]);

    createUiStore(storage).getState().updateSettings({ density: "compact" });
    changed(UI_STATE_KEY);
    expect(uiStore.getState().settings.density).toBe("compact");

    storage.setItem(THEME_KEY, "dark");
    changed(THEME_KEY);
    expect(uiStore.getState().theme).toBe("dark");

    expect(registry.hasModule("gmail")).toBe(false);
    storage.setItem(
      GOOGLE_CLIENT_ID_KEY,
      JSON.stringify("1-abc.apps.googleusercontent.com"),
    );
    changed(GOOGLE_CLIENT_ID_KEY);
    expect(registry.hasModule("gmail")).toBe(true);
  });

  it("have changed signatures read again", () => {
    const { queryClient, changed } = setup();
    const accountId = asAccountId("microsoft:max@example.com");
    const read = vi.spyOn(queryClient, "invalidateQueries");
    changed(signaturesKey(accountId));
    expect(read).toHaveBeenCalledWith({
      queryKey: queryKeys.senders(accountId),
    });
  });

  it("are caught up with when the browser brings the page back", () => {
    const { storage, registry, changed, stop } = setup();
    saveAccounts(storage, [DEMO_ACCOUNT]);
    const show = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    show(false);
    expect(registry.list()).toEqual([]);
    show(true);
    expect(registry.list()).toHaveLength(1);

    stop();
    saveAccounts(storage, []);
    changed(ACCOUNTS_KEY);
    expect(registry.list()).toHaveLength(1);
  });
});
