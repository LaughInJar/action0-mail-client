import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  useAccountHandle,
  useAccountRegistry,
  useAccounts,
  useMailServerAccounts,
} from "../../accounts/context";
import type { AccountId } from "../../core/ids";
import { useRoute, useRouter, useUi } from "../../state/context";
import { useAccountOrder } from "../accounts/useAccountOrder";
import { Icon } from "../common/Icon";
import { IconButton } from "../common/IconButton";
import { useComposeActions } from "../composer/useComposeActions";
import { AppSwitch } from "../layout/AppSwitch";
import { SidebarHeader } from "../layout/SidebarHeader";
import { FolderFilter } from "./FolderFilter";
import { MailboxTree, type MailboxTreeProps } from "./MailboxTree";
import { useT } from "../../i18n/context";
import { mailboxTexts } from "../labels/mailboxTexts";
import { useAsk } from "../common/useAsk";

/** What the sidebar and its parts call after something was chosen. */
type SidebarProps = Pick<MailboxTreeProps, "onNavigate">;

/** Column (a): app title, account/mailbox tree and account management. */
export function Sidebar({ onNavigate }: SidebarProps) {
  const compose = useComposeActions();
  const scroller = useRef<HTMLDivElement>(null);
  const t = useT();
  return (
    <nav
      aria-label={t.accounts.mailboxes}
      className="flex h-full min-h-0 flex-col bg-zinc-50 dark:bg-zinc-900"
    >
      <SidebarHeader {...(onNavigate ? { onNavigate } : {})} />
      <AppSwitch {...(onNavigate ? { onNavigate } : {})} />
      {compose.canCompose && (
        <div className="px-2 pt-1 pb-2">
          <button
            type="button"
            onClick={() => {
              onNavigate?.();
              compose.compose();
            }}
            className="flex w-full items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 pointer-coarse:min-h-11"
          >
            <Icon name="pencil" className="size-4" />
            <span className="flex-1 text-left">{t.layout.compose}</span>
            <kbd className="font-sans text-xs font-normal opacity-75 pointer-coarse:hidden">
              c
            </kbd>
          </button>
        </div>
      )}
      <FolderFilter />
      <div
        ref={scroller}
        // `relative` keeps the items' screen reader texts inside: they're
        // absolute, and would make the page itself scroll.
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <MailboxTree
          scroller={scroller}
          {...(onNavigate ? { onNavigate } : {})}
        />
        <LabelButtons {...(onNavigate ? { onNavigate } : {})} />
      </div>
      <AccountsPanel />
    </nav>
  );
}

/** "New label" and "Manage labels" for the account being shown. */
function LabelButtons({ onNavigate }: SidebarProps) {
  const route = useRoute();
  const handle = useAccountHandle(route?.accountId);
  const setLabelDialog = useUi((state) => state.setLabelDialog);
  const setManageLabels = useUi((state) => state.setManageLabels);
  const l = mailboxTexts(useT(), handle?.provider.capabilities);
  if (!handle?.provider.capabilities.manageMailboxes) return null;
  const { id } = handle.account;
  const button =
    "flex items-center gap-1 rounded-md px-2 py-1 text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 pointer-coarse:min-h-11";
  return (
    <div className="flex flex-wrap gap-1 px-2 pb-3 text-xs">
      <button
        type="button"
        className={button}
        onClick={() => {
          onNavigate?.();
          setLabelDialog({ mode: "create", accountId: id });
        }}
      >
        <Icon name="plus" className="size-3.5" />
        {l.newLabel}
      </button>
      <button
        type="button"
        className={button}
        onClick={() => {
          onNavigate?.();
          setManageLabels(id);
        }}
      >
        <Icon name="tag" className="size-3.5" />
        {l.manageLabels}
      </button>
    </div>
  );
}

/**
 * Lists accounts with "Sign out" and, with several, buttons that change
 * their order; offers to add more.
 */
function AccountsPanel() {
  const registry = useAccountRegistry();
  const accounts = useAccounts();
  const route = useRoute();
  const router = useRouter();
  const setAddAccountOpen = useUi((state) => state.setAddAccountOpen);
  const order = useAccountOrder();
  const several = accounts.length > 1;
  const a = useT().accounts;
  const listRef = useRef<HTMLUListElement>(null);
  /** The account just moved, and which way: its button keeps the focus. */
  const moved = useRef<{ id: AccountId; step: -1 | 1 } | null>(null);
  useLayoutEffect(() => {
    const last = moved.current;
    moved.current = null;
    if (!last) return;
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-account]") ?? [],
    )
      .find((item) => item.dataset.account === last.id)
      ?.querySelectorAll<HTMLButtonElement>("[data-move] button");
    if (!buttons) return;
    // At the end of the list only the other one works.
    const [up, down] = buttons;
    const [same, other] = last.step === -1 ? [up, down] : [down, up];
    (same?.disabled ? other : same)?.focus();
  }, [accounts]);
  const move = (id: AccountId, step: -1 | 1) => {
    moved.current = { id, step };
    order.moveBy(id, step);
  };

  return (
    <details className="group border-t border-zinc-200 text-sm dark:border-zinc-800">
      <summary className="flex cursor-default list-none items-center gap-2 px-4 py-2 text-zinc-600 select-none hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-800 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <Icon name="user" />
        <span className="flex-1">{a.accounts}</span>
        <Icon
          name="chevron-right"
          className="size-3.5 transition-transform group-open:rotate-90"
        />
      </summary>
      <ul
        ref={listRef}
        className="max-h-[50dvh] space-y-1 overflow-y-auto px-2 pb-2"
      >
        {accounts.map(({ account }, index) => (
          <li
            key={account.id}
            data-account={account.id}
            className="flex flex-wrap items-center gap-x-2 rounded-md px-2 py-1"
          >
            <span
              className={`min-w-0 truncate text-zinc-700 dark:text-zinc-300 ${several ? "basis-full" : "flex-1"}`}
            >
              {account.email}
            </span>
            {account.type === "imap" && (
              <ForgetCertificate
                accountId={account.id}
                address={account.email}
              />
            )}
            <button
              type="button"
              className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
              onClick={() => {
                if (route?.accountId === account.id)
                  router.navigate(null, { replace: true });
                void registry.remove(account.id);
              }}
            >
              <Icon name="log-out" className="size-3.5" />
              {a.signOut}
            </button>
            {several && (
              <span data-move className="ml-auto flex">
                <IconButton
                  label={a.moveUp}
                  icon="chevron-up"
                  disabled={index === 0}
                  onClick={() => {
                    move(account.id, -1);
                  }}
                />
                <IconButton
                  label={a.moveDown}
                  icon="chevron-down"
                  disabled={index === accounts.length - 1}
                  onClick={() => {
                    move(account.id, 1);
                  }}
                />
              </span>
            )}
          </li>
        ))}
        <li>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-blue-700 hover:bg-zinc-200/60 dark:text-blue-300 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
            onClick={() => {
              setAddAccountOpen(true);
            }}
          >
            <Icon name="plus" />
            {a.addAccount}
          </button>
        </li>
      </ul>
    </details>
  );
}

/**
 * "Forget certificate" for a mail server account whose certificate the
 * user trusted while adding it (the system doesn't).
 */
function ForgetCertificate({
  accountId,
  address,
}: {
  readonly accountId: string;
  readonly address: string;
}) {
  const servers = useMailServerAccounts();
  const ask = useAsk();
  const t = useT();
  const q = t.imap.forgetQuestion;
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    let current = true;
    void servers
      ?.info(accountId)
      .then((info) => {
        if (current) setPinned(info?.pinned === true);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [servers, accountId]);
  if (!servers || !pinned) return null;
  return (
    <button
      type="button"
      className="rounded px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
      onClick={() => {
        void ask({
          title: q.title,
          message: q.message(address),
          options: [{ value: "forget", label: q.confirm, tone: "danger" }],
        }).then(async (answer) => {
          if (answer !== "forget") return;
          await servers.forgetCertificate(accountId);
          setPinned(false);
        });
      }}
    >
      {t.imap.forgetCertificate}
    </button>
  );
}
