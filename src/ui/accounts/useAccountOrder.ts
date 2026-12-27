import { useMemo } from "react";
import { useAccountRegistry } from "../../accounts/context";
import type { AccountId } from "../../core/ids";
import { useT } from "../../i18n/context";
import { useUiStore } from "../../state/context";

/** Changes the order of the accounts, each time with an undo toast. */
export interface AccountOrder {
  /** Moves an account to the place of another one. */
  readonly moveTo: (id: AccountId, target: AccountId) => void;
  /** Moves an account up (-1) or down (1); false if it's at that end. */
  readonly moveBy: (id: AccountId, step: -1 | 1) => boolean;
}

/**
 * {@link AccountOrder} of the connected accounts. The order applies
 * everywhere accounts are listed, and is stored with the account list (per
 * browser or app).
 */
export function useAccountOrder(): AccountOrder {
  const registry = useAccountRegistry();
  const store = useUiStore();
  const t = useT();
  return useMemo(() => {
    const move = (id: AccountId, to: (from: number) => number) => {
      const before = registry.list().map((handle) => handle.account.id);
      const from = before.indexOf(id);
      const index = to(from);
      if (from < 0 || index === from || before[index] === undefined)
        return false;
      registry.setOrder(before.toSpliced(from, 1).toSpliced(index, 0, id));
      store.getState().showToast({
        message: t.accounts.moved,
        tone: "info",
        revert: () => {
          registry.setOrder(before);
        },
      });
      return true;
    };
    return {
      moveTo: (id, target) => {
        move(id, () =>
          registry.list().findIndex((handle) => handle.account.id === target),
        );
      },
      moveBy: (id, step) => move(id, (from) => from + step),
    };
  }, [registry, store, t]);
}
