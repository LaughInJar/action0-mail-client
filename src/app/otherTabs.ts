import type { AccountRegistry } from "../accounts/AccountRegistry";
import { ACCOUNTS_KEY } from "../accounts/accountStorage";
import type { ProviderSetup } from "../accounts/types";
import type { QueryClient } from "@tanstack/react-query";
import { asAccountId } from "../core/ids";
import { queryKeys } from "../data/keys";
import { accountOfSenderKey } from "../providers/senderStore";
import { THEME_KEY } from "../state/theme";
import { UI_STATE_KEY, type UiStore } from "../state/uiStore";
import { GOOGLE_CLIENT_ID_KEY } from "./googleSetup";
import { MICROSOFT_CLIENT_ID_KEY } from "./microsoftSetup";

/** What {@link watchOtherTabs} keeps in step. */
export interface OtherTabsOptions {
  readonly window: Window;
  /** The storage the tabs share (localStorage). */
  readonly storage: Storage | undefined;
  readonly registry: AccountRegistry;
  readonly uiStore: UiStore;
  readonly queryClient: QueryClient;
  readonly setups: readonly ProviderSetup[];
}

/**
 * Keeps this tab in step with action0 in other tabs of the browser: the
 * account list, the settings (templates, signatures, reminder marks and
 * account colours included), the theme, and Google's and Microsoft's client
 * IDs apply here as soon as they're stored there. Returns a function that
 * stops it.
 */
export function watchOtherTabs({
  window: win,
  storage,
  registry,
  uiStore,
  queryClient,
  setups,
}: OtherTabsOptions): () => void {
  /** Registers a provider whose client ID was entered elsewhere. */
  const setUp = (type: ProviderSetup["type"]) => {
    const setup = setups.find((candidate) => candidate.type === type);
    const current = setup?.current();
    if (setup && current?.source === "browser") setup.apply(current.value);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== storage || event.key === null) return;
    switch (event.key) {
      case ACCOUNTS_KEY:
        registry.adoptStored();
        break;
      case UI_STATE_KEY:
      case THEME_KEY:
        uiStore.getState().adoptStored();
        break;
      case GOOGLE_CLIENT_ID_KEY:
        setUp("gmail");
        break;
      case MICROSOFT_CLIENT_ID_KEY:
        setUp("microsoft");
        break;
      default: {
        const accountId = accountOfSenderKey(event.key);
        if (accountId)
          void queryClient.invalidateQueries({
            queryKey: queryKeys.senders(asAccountId(accountId)),
          });
      }
    }
  };
  // A page the browser had put aside didn't hear of anything meanwhile.
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    registry.adoptStored();
    uiStore.getState().adoptStored();
  };
  win.addEventListener("storage", onStorage);
  win.addEventListener("pageshow", onPageShow);
  return () => {
    win.removeEventListener("storage", onStorage);
    win.removeEventListener("pageshow", onPageShow);
  };
}
