import { useAccounts } from "../../accounts/context";
import type { AccountId } from "../../core/ids";
import { useT } from "../../i18n/context";
import type { MenuPosition } from "../../state/uiStore";
import { ContextMenu } from "../common/ContextMenu";
import { useAccountOrder } from "./useAccountOrder";

/** Props of {@link AccountMenu}. */
export interface AccountMenuProps {
  readonly accountId: AccountId;
  readonly at: MenuPosition;
  readonly onClose: () => void;
}

/** The context menu of an account in the folder tree: its place in the list. */
export function AccountMenu({ accountId, at, onClose }: AccountMenuProps) {
  const accounts = useAccounts();
  const order = useAccountOrder();
  const a = useT().accounts;
  const index = accounts.findIndex(({ account }) => account.id === accountId);
  const email = accounts[index]?.account.email;
  if (email === undefined) return null;
  return (
    <ContextMenu
      label={a.actionsFor(email)}
      title={email}
      at={at}
      entries={[
        {
          id: "move-up",
          label: a.moveUp,
          icon: "chevron-up",
          disabled: index === 0,
          run: () => {
            order.moveBy(accountId, -1);
          },
        },
        {
          id: "move-down",
          label: a.moveDown,
          icon: "chevron-down",
          disabled: index === accounts.length - 1,
          run: () => {
            order.moveBy(accountId, 1);
          },
        },
      ]}
      onClose={onClose}
    />
  );
}
