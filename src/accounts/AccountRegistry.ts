import type { AuthSession } from "../auth/types";
import type { AccountId } from "../core/ids";
import type { Account, ProviderType } from "../core/model";
import { Emitter } from "../lib/emitter";
import { loadAccounts, saveAccounts } from "./accountStorage";
import type { AccountHandle, ProviderModule } from "./types";

/** Options of {@link AccountRegistry}. */
export interface AccountRegistryOptions {
  readonly modules: readonly ProviderModule[];
  /** Where the account list is persisted (localStorage). */
  readonly storage: Storage | undefined;
  /** Called after an account was removed, e.g. to drop its cached data. */
  readonly onRemove?: (accountId: AccountId) => void;
}

/**
 * The connected accounts, each with its auth session and provider.
 * Framework-agnostic; React reads it through `useSyncExternalStore`.
 */
export class AccountRegistry {
  readonly #modules = new Map<ProviderType, ProviderModule>();
  readonly #storage: Storage | undefined;
  readonly #onRemove: ((accountId: AccountId) => void) | undefined;
  readonly #emitter = new Emitter();
  #handles: readonly AccountHandle[] = [];
  /** Persisted accounts whose provider isn't registered (yet); kept, not loaded. */
  #dormant: readonly Account[] = [];
  #moduleList: readonly ProviderModule[] = [];

  constructor({ modules, storage, onRemove }: AccountRegistryOptions) {
    for (const module of modules) this.#modules.set(module.type, module);
    this.#moduleList = [...this.#modules.values()];
    this.#storage = storage;
    this.#onRemove = onRemove;
  }

  /**
   * Recreates the persisted accounts. Accounts whose provider isn't
   * registered stay dormant (still persisted) until it is.
   */
  restore(): void {
    const accounts = loadAccounts(this.#storage);
    this.#handles = accounts.flatMap((account) => this.#load(account));
    this.#dormant = accounts.filter(
      (account) => !this.#modules.has(account.type),
    );
    this.#emitter.emit();
  }

  /**
   * Adds or replaces the module of a provider type at runtime (e.g. after
   * the user entered Google's client ID) and loads its dormant accounts.
   */
  registerModule(module: ProviderModule): void {
    this.#modules.set(module.type, module);
    this.#moduleList = [...this.#modules.values()];
    const waking = this.#dormant.filter(
      (account) => account.type === module.type,
    );
    this.#dormant = this.#dormant.filter(
      (account) => account.type !== module.type,
    );
    this.#handles = inOrder(
      [...this.#handles, ...waking.flatMap((account) => this.#load(account))],
      (handle) => handle.account.id,
      loadAccounts(this.#storage).map((account) => account.id),
    );
    this.#emitter.emit();
  }

  /** Whether accounts of this type can be added right now. */
  hasModule(type: ProviderType): boolean {
    return this.#modules.has(type);
  }

  /** Current accounts. The array identity only changes when the list changes. */
  list = (): readonly AccountHandle[] => this.#handles;

  get(id: AccountId): AccountHandle | undefined {
    return this.#handles.find((handle) => handle.account.id === id);
  }

  /** Provider modules that can add accounts. The array identity changes only when they change. */
  availableModules = (): readonly ProviderModule[] => this.#moduleList;

  /**
   * Connects a new account interactively. Must be called from a user
   * gesture. Re-adding a known account replaces its session. `input` is
   * passed to the module (a mail server account's setup).
   */
  async add(type: ProviderType, input?: unknown): Promise<AccountHandle> {
    const module = this.#modules.get(type);
    if (!module) throw new Error(`No provider module for "${type}"`);
    const { account, auth } = await module.connect(input);
    const handle = handleOf(module, account, auth);
    const index = this.#handles.findIndex((h) => h.account.id === account.id);
    this.#handles =
      index === -1
        ? [...this.#handles, handle]
        : this.#handles.map((h, i) => (i === index ? handle : h));
    this.#persistAdded(account);
    return handle;
  }

  /**
   * Adds an account whose session its module restores without signing in
   * (the demo's second account). A known account is left as it is.
   */
  addKnown(account: Account): AccountHandle | undefined {
    const known = this.get(account.id);
    if (known) return known;
    const [handle] = this.#load(account);
    if (!handle) return undefined;
    this.#handles = [...this.#handles, handle];
    this.#persistAdded(account);
    return handle;
  }

  /**
   * Puts the accounts in this order, here and in the stored list. Accounts
   * that aren't named (not loaded, or added by another tab) keep their place.
   */
  setOrder(ids: readonly AccountId[]): void {
    this.#handles = inOrder(this.#handles, (handle) => handle.account.id, ids);
    this.#persist((accounts) => inOrder(accounts, (a) => a.id, ids));
  }

  /** Signs out (revoking the token where possible) and forgets the account. */
  async remove(id: AccountId): Promise<void> {
    const handle = this.get(id);
    if (!handle) return;
    this.#handles = this.#handles.filter((h) => h !== handle);
    this.#persist((accounts) => accounts.filter((a) => a.id !== id));
    await this.#forget(handle);
  }

  /**
   * Takes over the stored account list after another tab changed it:
   * accounts added there appear (each tab signs in for itself), accounts
   * removed there are forgotten here too, and their order is the same.
   */
  adoptStored(): void {
    const accounts = loadAccounts(this.#storage);
    const kept = accounts.flatMap(
      (account) => this.get(account.id) ?? this.#load(account),
    );
    this.#dormant = accounts.filter(
      (account) => !this.#modules.has(account.type),
    );
    const gone = this.#handles.filter((handle) => !kept.includes(handle));
    if (
      kept.length === this.#handles.length &&
      kept.every((handle, index) => handle === this.#handles[index])
    )
      return;
    this.#handles = kept;
    this.#emitter.emit();
    for (const handle of gone) void this.#forget(handle);
  }

  subscribe = (listener: () => void): (() => void) =>
    this.#emitter.subscribe(listener);

  #load(account: Account): AccountHandle[] {
    const module = this.#modules.get(account.type);
    if (!module) return [];
    return [handleOf(module, account, module.restore(account))];
  }

  /** Drops what's cached of an account that's no longer in the list, and its session. */
  async #forget(handle: AccountHandle): Promise<void> {
    this.#onRemove?.(handle.account.id);
    try {
      await handle.auth.signOut();
    } catch {
      // The account is gone locally either way.
    }
  }

  #persistAdded(account: Account) {
    this.#persist((accounts) =>
      accounts.some((a) => a.id === account.id)
        ? accounts.map((a) => (a.id === account.id ? account : a))
        : [...accounts, account],
    );
  }

  /** Changes the stored list, which other tabs may have changed too. */
  #persist(change: (accounts: readonly Account[]) => readonly Account[]) {
    saveAccounts(this.#storage, change(loadAccounts(this.#storage)));
    this.#emitter.emit();
  }
}

/**
 * `items` with those named in `ids` in that order, in the places they have
 * together now; the others stay where they are.
 */
function inOrder<T>(
  items: readonly T[],
  idOf: (item: T) => AccountId,
  ids: readonly AccountId[],
): T[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  const rankOf = (item: T) => rank.get(idOf(item));
  const named = items
    .filter((item) => rankOf(item) !== undefined)
    .sort((a, b) => (rankOf(a) ?? 0) - (rankOf(b) ?? 0));
  let next = 0;
  return items.map((item) =>
    rankOf(item) === undefined ? item : (named[next++] ?? item),
  );
}

/** An account with its session, mail provider and (if any) calendars, filters and contacts. */
function handleOf(
  module: ProviderModule,
  account: Account,
  auth: AuthSession,
): AccountHandle {
  return {
    account,
    auth,
    provider: module.createProvider(account, auth),
    ...(module.createCalendar
      ? { calendar: module.createCalendar(account, auth) }
      : {}),
    ...(module.createFilters
      ? { filters: module.createFilters(account, auth) }
      : {}),
    ...(module.createContacts
      ? { contacts: module.createContacts(account, auth) }
      : {}),
  };
}
