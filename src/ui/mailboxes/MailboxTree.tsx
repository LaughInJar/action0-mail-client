import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAccounts, useAuthStatus } from "../../accounts/context";
import { findMailbox } from "../../data/hooks";
import { cachedMailboxes } from "../../data/mutations";
import type { AccountHandle } from "../../accounts/types";
import {
  asAccountId,
  asMailboxId,
  messageRef,
  type AccountId,
  type MailboxId,
} from "../../core/ids";
import type { ProviderCapabilities } from "../../core/provider";
import { usePlatform } from "../../platform/context";
import { useRoute, useRouter, useUi, useUiStore } from "../../state/context";
import { sameList, type Route } from "../../state/router";
import {
  UNIFIED_ROLES,
  unifiedRoleOf,
  type UnifiedRole,
} from "../../data/unified";
import { findFolded } from "../../lib/text";
import { useMailActions } from "../actions/useMailActions";
import { useAccountColors } from "../accounts/accountColors";
import { useAccountOrder } from "../accounts/useAccountOrder";
import { useCoarsePointer } from "../layout/useBreakpoint";
import { useCurrentList } from "../messages/useCurrentList";
import {
  ALL_INBOXES_FROM,
  useCombinedCount,
  useOpenCombined,
} from "./allInboxes";
import { Icon } from "../common/Icon";
import { useScheduledMail, useSnoozedMail } from "../../data/scheduled";
import type { Mailbox } from "../../core/model";
import { focusViews, isFocusView, isSplit } from "../../core/focus";
import { useFocusSetting } from "../messages/useFocusedInbox";
import { mailboxIcon, ROLE_ICONS } from "./mailboxIcon";
import { wantsAppMenu } from "../common/menuPosition";
import { useDragScroll } from "../common/useDragScroll";
import { useLongPress } from "../messages/useLongPress";
import { useHoverOpen } from "./useHoverOpen";
import {
  badgeCount,
  buildMailboxTree,
  expandedByDefault,
  filterMailboxTree,
  type MailboxNode,
} from "./buildTree";
import { FOLDER_FILTER_ID } from "./FolderFilter";
import { hasMailboxMenu } from "./mailboxMenuItems";
import { useMailboxList } from "../common/mailboxNames";
import { useT } from "../../i18n/context";

/**
 * The tree item currently under a drag, and whether the drop would only
 * add a label, or isn't possible (a mailbox of another account).
 */
interface DropHighlight {
  readonly key: string;
  readonly copy: boolean;
  readonly otherAccount?: boolean;
  /** An Outlook category: dropping adds it (the mail stays in its folder). */
  readonly category?: boolean;
}

const DropContext = createContext<DropHighlight | null>(null);

/** An account being dragged to another place, and the one it's over. */
interface AccountDrag {
  readonly id: AccountId;
  readonly over: AccountId | null;
}

/** Where a dragged account would go: before or after which account. */
const AccountDropContext = createContext<{
  readonly at: AccountId;
  readonly edge: "before" | "after";
} | null>(null);

/** The folder filter's text (blank when not filtering). */
const FilterContext = createContext("");

/**
 * Per account: the mailbox shown as selected (the Inbox while Focused or
 * Other is open) and what the Inbox opens (Focused, when it's split).
 */
const SelectionContext = createContext<{
  readonly selected?: MailboxId;
  readonly inboxOpens?: MailboxId;
}>({});

/** The views that show only while they list mail: Scheduled and Snoozed. */
type CountedRole = "scheduled" | "snoozed";

/** How much scheduled and snoozed mail each account has. */
const CountsContext = createContext<
  Readonly<Record<CountedRole, ReadonlyMap<AccountId, number>>>
>({ scheduled: new Map(), snoozed: new Map() });

const total = (counts: ReadonlyMap<AccountId, number>) =>
  [...counts.values()].reduce((sum, n) => sum + n, 0);

/** Props of {@link MailboxTree}. */
export interface MailboxTreeProps {
  /** Called after a mailbox was chosen (e.g. to close the drawer). */
  readonly onNavigate?: () => void;
  /** What the tree scrolls in: dragging mail to its edges scrolls it. */
  readonly scroller: RefObject<HTMLElement | null>;
}

/** The keys that decide whether a drop only adds a label. */
type DragKeys = Pick<DragEvent, "ctrlKey" | "altKey">;

/** The keys of the tree items above `item`, the nearest first. */
function parentKeys(tree: HTMLElement | null, item: HTMLElement): string[] {
  const parents = new Map(
    Array.from(
      tree?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
      ({ dataset }) => [dataset.key, dataset.parentKey],
    ),
  );
  const keys: string[] = [];
  let key = item.dataset.parentKey;
  while (key !== undefined) {
    keys.push(key);
    key = parents.get(key);
  }
  return keys;
}

/**
 * The accounts and their mailboxes as one ARIA tree (flat DOM with
 * `aria-level`). Tab goes to the open mailbox, or the first item when that
 * isn't shown; arrow keys move between visible items, ←/→ collapse and
 * expand, Enter or Space opens a mailbox. Clicks are delegated to the tree.
 * While the folder filter has text, only matches and their parents show,
 * all expanded. The user's own labels have a menu (rename, colour, ...):
 * the ⋯ button on the selected one, right-click, long-press, or Shift+F10
 * and the Menu key. Mail dragged over a collapsed item opens it after a
 * while; when the drag ends it closes, unless it's above the drop's target.
 * With several accounts their order can be changed: by dragging an
 * account's header (mouse), with Alt+↑/↓ on it, or in its menu.
 */
export function MailboxTree({ onNavigate, scroller }: MailboxTreeProps) {
  const accounts = useAccounts();
  const route = useRoute();
  const router = useRouter();
  const treeRef = useRef<HTMLDivElement>(null);
  const toggleNode = useUi((state) => state.toggleNode);
  const store = useUiStore();
  const actions = useMailActions();
  const { sources } = useCurrentList();
  const queryClient = useQueryClient();
  const openCombined = useOpenCombined();
  const [drop, setDrop] = useState<DropHighlight | null>(null);
  const order = useAccountOrder();
  const [accountDrag, setAccountDrag] = useState<AccountDrag | null>(null);
  const accountDrop = useMemo(() => {
    if (!accountDrag?.over || accountDrag.over === accountDrag.id) return null;
    const indexOf = (id: AccountId) =>
      accounts.findIndex(({ account }) => account.id === id);
    const up = indexOf(accountDrag.over) < indexOf(accountDrag.id);
    return { at: accountDrag.over, edge: up ? "before" : "after" } as const;
  }, [accountDrag, accounts]);
  /** The key of the account moved with the keyboard: it keeps the focus. */
  const movedKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    // An element that changes its place in the page loses the focus.
    const key = movedKey.current;
    movedKey.current = null;
    if (key === null) return;
    Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    )
      .find((item) => item.dataset.key === key)
      ?.focus();
  }, [accounts]);
  // The tree is the tab stop until the focus is in it, then none is: Tab
  // and Shift+Tab leave. The open mailbox alone can't be the stop, since it
  // may be in a collapsed branch or filtered out.
  const [focusInside, setFocusInside] = useState(false);
  const filter = useUi((state) => state.folderFilter).trim();
  const a = useT().accounts;
  const scheduled = useScheduledMail();
  const snoozed = useSnoozedMail();
  const counts = useMemo(
    () => ({ scheduled: scheduled.counts, snoozed: snoozed.counts }),
    [scheduled.counts, snoozed.counts],
  );

  /**
   * Opens the context menu of a mailbox or account `item`: at a pointer
   * position, below an anchor element, or below the item itself. False if
   * the item has no menu (a single account, All inboxes, Sent in the
   * desktop app).
   */
  const openMenu = (
    item: HTMLElement,
    at?: { x: number; y: number } | Element,
  ) => {
    const { accountId, mailboxId, menu } = item.dataset;
    if (!accountId || menu !== "true") return false;
    let position;
    if (at && "x" in at && !(at instanceof Element))
      position = { x: at.x, y: at.y, flipY: at.y };
    else {
      const rect = (at ?? item).getBoundingClientRect();
      position = {
        x: at ? rect.left : rect.left + 24,
        y: rect.bottom,
        flipY: rect.top,
      };
    }
    const about = { accountId: asAccountId(accountId), at: position };
    store
      .getState()
      .setContextMenu(
        mailboxId
          ? { kind: "mailbox", mailboxId: asMailboxId(mailboxId), ...about }
          : { kind: "account", ...about },
      );
    return true;
  };
  // A long press opens the item's menu; without one it's a tap.
  const pressOpenedMenu = useRef(false);
  const longPress = useLongPress((target) => {
    const item = (target as HTMLElement).closest<HTMLElement>(
      '[role="treeitem"]',
    );
    pressOpenedMenu.current = item ? openMenu(item) : false;
  });

  /** The mailbox under a drag, if the dragged messages may go there. */
  const dropTargetOf = (item: HTMLElement | null) => {
    const dragging = store.getState().dragging;
    if (!item || !dragging) return undefined;
    const {
      key = "",
      accountId,
      mailboxId,
      assignable,
      role,
      kind,
    } = item.dataset;
    if (accountId === undefined || mailboxId === undefined) return undefined;
    if (assignable !== "true") return undefined;
    // The mailbox they're listed in isn't a target.
    const current = router.getRoute();
    const listedId = current?.unified
      ? sources.get(asAccountId(accountId))?.scope?.id
      : current?.accountId === accountId
        ? current.mailboxId
        : undefined;
    // Focused and Other are the Inbox.
    const listedBox = findMailbox(
      cachedMailboxes(queryClient, asAccountId(accountId)),
      listedId,
    );
    const listed = isFocusView(listedBox) ? listedBox?.parentId : listedId;
    if (listed === mailboxId) return undefined;
    const folders = accounts
      .find((handle) => handle.account.id === accountId)
      ?.provider.capabilities.mailboxKinds.includes("folder");
    return {
      item,
      key,
      role,
      mailboxId: asMailboxId(mailboxId),
      keys: dragging.keys,
      category: folders === true && kind === "label",
      // Mail can't move between accounts.
      otherAccount: dragging.keys.some(
        (dragged) => messageRef(dragged).accountId !== accountId,
      ),
    };
  };

  // Ctrl (Linux/Windows) or Alt/Option (macOS) while dropping: only add the
  // label. Spam and Trash aren't labels, so there it always moves.
  const wantsCopy = (
    held: DragKeys,
    target: { readonly role: string | undefined; readonly category: boolean },
  ) =>
    target.category ||
    ((held.ctrlKey || held.altKey) &&
      actions.canLabel &&
      target.role !== "trash" &&
      target.role !== "junk");

  const itemAt = (target: EventTarget | null) =>
    (target as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]') ??
    null;
  const hoverOpen = useHoverOpen();
  /** Keys held at the last `dragover`: scrolling below the pointer has none. */
  const held = useRef<DragKeys>({ ctrlKey: false, altKey: false });

  /**
   * Shows where a drop on `item` goes, and opens it after a while if it's
   * collapsed. What the drop would do, or undefined if it can't.
   */
  const dragOver = (item: HTMLElement | null) => {
    hoverOpen(item);
    const target = dropTargetOf(item);
    if (!target) {
      setDrop(null);
      return undefined;
    }
    if (target.otherAccount) {
      setDrop((current) =>
        current?.key === target.key && current.otherAccount === true
          ? current
          : { key: target.key, copy: false, otherAccount: true },
      );
      return "none";
    }
    const copy = wantsCopy(held.current, target);
    setDrop((current) =>
      current?.key === target.key && current.copy === copy
        ? current
        : { key: target.key, copy, category: target.category },
    );
    return copy ? "copy" : "move";
  };
  /**
   * Shows where the dragged account goes when it's dropped on `target`: an
   * account's header or anything in it. False if it can't go there.
   */
  const dragAccountOver = (target: EventTarget | null) => {
    const id = (target as Element | null)?.closest<HTMLElement>(
      "[data-account-section]",
    )?.dataset.accountSection;
    const over = id === undefined ? null : asAccountId(id);
    setAccountDrag((current) =>
      current && current.over !== over ? { ...current, over } : current,
    );
    return over !== null && over !== accountDrag?.id;
  };
  const dragLeft = () => {
    hoverOpen(null);
    setDrop(null);
    if (accountDrag) setAccountDrag({ ...accountDrag, over: null });
  };
  useDragScroll({
    scroller,
    dragging: () => accountDrag !== null || store.getState().dragging !== null,
    onScrolled: (x, y) => {
      const target = document.elementFromPoint(x, y);
      if (accountDrag) dragAccountOver(target);
      else dragOver(itemAt(target));
    },
  });

  /** Only accounts are dragged from here (their headers). */
  const onDragStart = (event: DragEvent<HTMLDivElement>) => {
    const item = itemAt(event.target);
    const id = item?.dataset.accountId;
    if (!item?.draggable || id === undefined) return;
    event.dataTransfer.effectAllowed = "move";
    // Firefox only starts a drag with some data set; nothing else takes this.
    event.dataTransfer.setData("application/x-a0-account", id);
    setAccountDrag({ id: asAccountId(id), over: null });
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (accountDrag) {
      if (!dragAccountOver(event.target)) return;
      event.dataTransfer.dropEffect = "move";
      event.preventDefault();
      return;
    }
    held.current = { ctrlKey: event.ctrlKey, altKey: event.altKey };
    const effect = dragOver(itemAt(event.target));
    if (effect === undefined) return;
    event.dataTransfer.dropEffect = effect;
    if (effect !== "none") event.preventDefault();
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (accountDrag) {
      setAccountDrag(null);
      if (!accountDrop) return;
      event.preventDefault();
      order.moveTo(accountDrag.id, accountDrop.at);
      return;
    }
    const target = dropTargetOf(itemAt(event.target));
    dragLeft();
    if (!target || target.otherAccount) return;
    event.preventDefault();
    // What's above the target stays open, to show where the mail went.
    const { openedByDrag, setDragging } = store.getState();
    for (const key of parentKeys(treeRef.current, target.item))
      if (openedByDrag.has(key)) toggleNode(key);
    setDragging(null);
    if (wantsCopy(event, target))
      actions.setLabels([target.mailboxId], [], target.keys);
    else actions.moveTo(target.mailboxId, target.keys);
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (longPress.consumeClick() && pressOpenedMenu.current) return;
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>('[role="treeitem"]');
    if (!item) return;
    const menuButton = target.closest("[data-label-menu]");
    if (menuButton) {
      openMenu(item, menuButton);
      return;
    }
    const combined = UNIFIED_ROLES.find(
      (role) => role === item.dataset.unified,
    );
    if (combined) {
      if (openCombined(combined)) {
        store.getState().setFolderFilter("");
        onNavigate?.();
      }
      return;
    }
    const { key = "", accountId, selectable, hasChildren } = item.dataset;
    // A split Inbox opens on Focused.
    const mailboxId = item.dataset.opens ?? item.dataset.mailboxId;
    const onChevron = target.closest("[data-toggle]") !== null;
    if (hasChildren === "true" && (onChevron || selectable !== "true")) {
      // While filtering, everything that's shown is expanded.
      if (!filter) toggleNode(key);
      return;
    }
    if (
      selectable !== "true" ||
      accountId === undefined ||
      mailboxId === undefined
    )
      return;
    const destination = {
      accountId: asAccountId(accountId),
      mailboxId: asMailboxId(mailboxId),
    };
    if (!sameList(router.getRoute(), destination)) router.navigate(destination);
    store.getState().setFolderFilter("");
    onNavigate?.();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    );
    const current = (event.target as HTMLElement).closest<HTMLElement>(
      '[role="treeitem"]',
    );
    if (!current) return;
    const index = items.indexOf(current);
    const expanded = current.getAttribute("aria-expanded");
    const focus = (item: HTMLElement | undefined) => item?.focus();
    const { key, accountId, mailboxId } = current.dataset;
    if (
      event.altKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      accountId !== undefined &&
      mailboxId === undefined
    ) {
      event.preventDefault();
      movedKey.current = key ?? null;
      const step = event.key === "ArrowUp" ? -1 : 1;
      if (!order.moveBy(asAccountId(accountId), step)) movedKey.current = null;
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        focus(items[index + 1]);
        break;
      case "ArrowUp":
        if (index === 0) document.getElementById(FOLDER_FILTER_ID)?.focus();
        else focus(items[index - 1]);
        break;
      case "Home":
        focus(items[0]);
        break;
      case "End":
        focus(items.at(-1));
        break;
      case "ArrowRight":
        if (expanded === "false" && !filter)
          toggleNode(current.dataset.key ?? "");
        else if (expanded === "true") focus(items[index + 1]);
        break;
      case "ArrowLeft":
        if (expanded === "true" && !filter)
          toggleNode(current.dataset.key ?? "");
        else
          focus(
            items.find(
              (item) => item.dataset.key === current.dataset.parentKey,
            ),
          );
        break;
      case "Enter":
      case " ":
        current.click();
        break;
      case "ContextMenu":
        if (!openMenu(current)) return;
        break;
      case "F10":
        if (!event.shiftKey || !openMenu(current)) return;
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (!wantsAppMenu(event)) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>(
      '[role="treeitem"]',
    );
    // Keyboard-made events (Menu key) have no pointer position.
    const fromPointer = event.clientX !== 0 || event.clientY !== 0;
    if (
      item &&
      openMenu(
        item,
        fromPointer ? { x: event.clientX, y: event.clientY } : undefined,
      )
    )
      event.preventDefault();
    else longPress.onContextMenu(event);
  };

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label={a.tree}
      tabIndex={focusInside ? -1 : 0}
      onFocus={(event) => {
        setFocusInside(true);
        if (event.target !== event.currentTarget) return;
        const item =
          event.currentTarget.querySelector<HTMLElement>(
            '[role="treeitem"][aria-selected="true"]',
          ) ??
          event.currentTarget.querySelector<HTMLElement>('[role="treeitem"]');
        item?.focus();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocusInside(false);
      }}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onDragStart={onDragStart}
      onDragEnd={() => {
        setAccountDrag(null);
      }}
      // Resting on a new item, some browsers send no `dragover` for it.
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          dragLeft();
      }}
      onDrop={onDrop}
      className="space-y-px px-2 py-2 focus:outline-none"
    >
      <FilterContext value={filter}>
        <CountsContext value={counts}>
          <DropContext value={drop}>
            {accounts.length >= ALL_INBOXES_FROM && (
              <CombinedBranch route={route} />
            )}
            <AccountDropContext value={accountDrop}>
              {accounts.map((handle) => (
                <AccountBranch key={handle.account.id} handle={handle} />
              ))}
            </AccountDropContext>
          </DropContext>
        </CountsContext>
      </FilterContext>
    </div>
  );
}

interface AccountBranchProps {
  readonly handle: AccountHandle;
}

function AccountBranch({ handle }: AccountBranchProps) {
  const { account, auth } = handle;
  const status = useAuthStatus(auth);
  const { data: mailboxes, isPending, isError } = useMailboxList(account.id);
  const filter = useContext(FilterContext);
  const counts = useContext(CountsContext);
  const scheduled = counts.scheduled.get(account.id) ?? 0;
  const snoozed = counts.snoozed.get(account.id) ?? 0;
  const focusSetting = useFocusSetting(account.id);
  const split = useMemo(
    () =>
      mailboxes && isSplit(mailboxes, focusSetting)
        ? focusViews(mailboxes)
        : undefined,
    [mailboxes, focusSetting],
  );
  const nodes = useMemo(() => {
    const tree = buildMailboxTree(
      withFocusedCount(
        withViewCounts(mailboxes ?? [], { scheduled, snoozed }),
        split?.focused,
      ),
    );
    return filter ? filterMailboxTree(tree, filter) : tree;
  }, [mailboxes, filter, scheduled, snoozed, split]);
  const route = useRoute();
  const selection = useMemo(() => {
    if (!route || route.unified || route.accountId !== account.id)
      return split ? { inboxOpens: split.focused.id } : {};
    const open = mailboxes?.find((mailbox) => mailbox.id === route.mailboxId);
    return {
      selected:
        isFocusView(open) && open?.parentId !== undefined
          ? open.parentId
          : route.mailboxId,
      ...(split ? { inboxOpens: split.focused.id } : {}),
    };
  }, [route, account.id, mailboxes, split]);
  const toggledNodes = useUi((state) => state.toggledNodes);
  const key = `account:${account.id}`;
  const openedByDrag = useUi((state) => state.openedByDrag.has(key));
  const expanded = filter !== "" || !toggledNodes.has(key) || openedByDrag;
  const a = useT().accounts;
  const several = useAccounts().length >= ALL_INBOXES_FROM;
  // Only needed to tell accounts apart in All inboxes.
  const colors = useAccountColors();
  const color = several ? colors.get(account.id) : undefined;
  const coarse = useCoarsePointer();
  const accountDrop = useContext(AccountDropContext);
  const dropEdge = accountDrop?.at === account.id && accountDrop.edge;

  let body;
  if (!expanded) body = null;
  else if (!mailboxes && status !== "signed-in")
    body = <TreeNote>{a.reconnectToLoad}</TreeNote>;
  else if (isPending) body = <TreeNote>{a.loadingFolders}</TreeNote>;
  else if (isError && !mailboxes)
    body = <TreeNote>{a.couldntLoadFolders}</TreeNote>;
  else if (filter && nodes.length === 0)
    body = <TreeNote>{a.noMatchingFolders}</TreeNote>;
  else
    body = nodes.map((node) => (
      <MailboxBranch
        key={node.mailbox.id}
        accountId={account.id}
        node={node}
        depth={2}
        parentKey={key}
        capabilities={handle.provider.capabilities}
      />
    ));

  return (
    <div
      role="none"
      data-account-section={account.id}
      className={`space-y-px rounded-md ${dropEdge ? "bg-blue-50 dark:bg-blue-500/15" : ""}`}
    >
      {dropEdge === "before" && <DropLine edge="before" />}
      <div
        role="treeitem"
        aria-level={1}
        aria-expanded={expanded}
        aria-selected={false}
        tabIndex={-1}
        draggable={several && !coarse}
        data-key={key}
        data-account-id={account.id}
        data-has-children="true"
        data-selectable="false"
        data-menu={String(several)}
        className={`${rowClass(false)} pl-2`}
      >
        <Chevron expanded={expanded} />
        <span className="relative shrink-0">
          <Icon name="user" className="size-4 text-zinc-500" />
          {color && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-zinc-50 dark:ring-zinc-950"
              style={{ backgroundColor: color }}
            />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-zinc-600 dark:text-zinc-300">
          {account.email}
        </span>
        {status === "expired" && (
          <span className="text-xs text-amber-700 dark:text-amber-400">
            {a.signedOut}
          </span>
        )}
      </div>
      <SelectionContext value={selection}>{body}</SelectionContext>
      {dropEdge === "after" && <DropLine edge="after" />}
    </div>
  );
}

/**
 * The line where a dragged account would go: before or after the account
 * it's in. It stays in view while that end of a long account isn't.
 */
function DropLine({ edge }: { readonly edge: "before" | "after" }) {
  return (
    <span
      aria-hidden="true"
      data-drop-edge={edge}
      className={`pointer-events-none sticky z-10 block h-0 ${edge === "before" ? "top-0 mb-0" : "bottom-0 -mt-px"}`}
    >
      <span
        className={`absolute inset-x-0 h-0.5 rounded-full bg-blue-600 dark:bg-blue-400 ${edge === "before" ? "top-0" : "bottom-0"}`}
      />
    </span>
  );
}

/**
 * "All accounts": the combined views (All inboxes, Starred, Sent,
 * Drafts), each every account's mailbox of that kind in one list.
 */
function CombinedBranch({ route }: { readonly route: Route }) {
  const filter = useContext(FilterContext);
  const toggledNodes = useUi((state) => state.toggledNodes);
  const a = useT().accounts;
  const key = "combined";
  const expanded = filter !== "" || !toggledNodes.has(key);
  const counts = useContext(CountsContext);
  const shown = UNIFIED_ROLES.filter(
    (role) =>
      ((role !== "scheduled" && role !== "snoozed") ||
        total(counts[role]) > 0) &&
      (filter === "" || findFolded(a.combined[role], filter) !== undefined),
  );
  if (filter !== "" && shown.length === 0) return null;
  return (
    <>
      <div
        role="treeitem"
        aria-level={1}
        aria-expanded={expanded}
        aria-selected={false}
        tabIndex={-1}
        data-key={key}
        data-has-children="true"
        data-selectable="false"
        className={`${rowClass(false)} pl-2`}
      >
        <Chevron expanded={expanded} />
        <Icon name="users" className="size-4 shrink-0 text-zinc-500" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-zinc-600 dark:text-zinc-300">
          {a.allAccounts}
        </span>
      </div>
      {expanded &&
        shown.map((role) => (
          <CombinedItem
            key={role}
            role={role}
            selected={route?.unified === true && unifiedRoleOf(route) === role}
          />
        ))}
    </>
  );
}

/** One combined view in the tree, with its unread or draft count. */
function CombinedItem({
  role,
  selected,
}: {
  readonly role: UnifiedRole;
  readonly selected: boolean;
}) {
  const filter = useContext(FilterContext);
  const combined = useCombinedCount(role);
  const counts = useContext(CountsContext);
  const count =
    role === "scheduled" || role === "snoozed" ? total(counts[role]) : combined;
  const a = useT().accounts;
  const name = a.combined[role];
  const bold = role === "inbox" && count > 0;
  return (
    <div
      role="treeitem"
      aria-level={2}
      aria-selected={selected}
      tabIndex={-1}
      data-key={`combined/${role}`}
      data-parent-key="combined"
      data-unified={role}
      data-selectable="true"
      data-has-children="false"
      data-match={filter === "" ? undefined : true}
      className={`${rowClass(selected)} pl-6`}
    >
      <span className="size-4 shrink-0" />
      <Icon name={ROLE_ICONS[role]} className="size-4 shrink-0" />
      <span
        className={`min-w-0 flex-1 truncate ${bold ? "font-semibold" : ""}`}
      >
        <Highlighted text={name} query={filter} />
      </span>
      {count > 0 && (
        <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
          <span className="sr-only">, </span>
          {count}
          <span className="sr-only">
            {role === "drafts"
              ? a.drafts(count)
              : role === "scheduled"
                ? a.scheduled(count)
                : role === "snoozed"
                  ? a.snoozed(count)
                  : a.unread}
          </span>
        </span>
      )}
    </div>
  );
}

/** A split Inbox counts Focused's mail (Other's shows on its tab). */
function withFocusedCount(
  mailboxes: readonly Mailbox[],
  focused: Mailbox | undefined,
): readonly Mailbox[] {
  const counts = focused?.counts;
  if (!counts) return mailboxes;
  return mailboxes.map((mailbox) =>
    mailbox.role === "inbox" ? { ...mailbox, counts } : mailbox,
  );
}

/**
 * Scheduled and Snoozed count their mail, and show only while there's
 * some (hidden otherwise).
 */
function withViewCounts(
  mailboxes: readonly Mailbox[],
  counts: Readonly<Record<CountedRole, number>>,
): readonly Mailbox[] {
  return mailboxes.map((mailbox) => {
    if (mailbox.role !== "scheduled" && mailbox.role !== "snoozed")
      return mailbox;
    const count = counts[mailbox.role];
    return {
      ...mailbox,
      hidden: count === 0,
      counts: { total: count, unread: 0 },
    };
  });
}

function TreeNote({ children }: { children: string }) {
  return <p className="py-1 pl-10 text-xs text-zinc-500">{children}</p>;
}

interface MailboxBranchProps {
  readonly accountId: AccountId;
  readonly node: MailboxNode;
  readonly depth: number;
  readonly parentKey: string;
  readonly capabilities: ProviderCapabilities;
}

function MailboxBranch({
  accountId,
  node,
  depth,
  parentKey,
  capabilities,
}: MailboxBranchProps) {
  const { mailbox, children } = node;
  const { selected: selectedId, inboxOpens } = useContext(SelectionContext);
  const toggledNodes = useUi((state) => state.toggledNodes);
  const filter = useContext(FilterContext);
  const key = `${accountId}/${mailbox.id}`;
  const openedByDrag = useUi((state) => state.openedByDrag.has(key));
  const hasChildren = children.length > 0;
  const expanded =
    hasChildren &&
    (filter !== "" ||
      openedByDrag ||
      expandedByDefault(mailbox) !== toggledNodes.has(key));
  const selected = selectedId === mailbox.id;
  const badge = badgeCount(mailbox);
  const drop = useContext(DropContext);
  const dropHere = drop?.key === key;
  const web = usePlatform().kind === "web";
  const menu = hasMailboxMenu(mailbox, capabilities, web);
  const a = useT().accounts;

  return (
    <>
      <div
        role="treeitem"
        aria-level={depth}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-selected={selected}
        tabIndex={-1}
        data-key={key}
        data-parent-key={parentKey}
        data-account-id={accountId}
        data-mailbox-id={mailbox.id}
        data-opens={mailbox.role === "inbox" ? inboxOpens : undefined}
        data-selectable={String(mailbox.selectable)}
        data-has-children={String(hasChildren)}
        data-assignable={String(mailbox.assignable)}
        data-role={mailbox.role}
        data-kind={mailbox.kind}
        data-match={node.match}
        data-menu={String(menu)}
        aria-haspopup={menu ? "menu" : undefined}
        aria-keyshortcuts={menu ? "Shift+F10" : undefined}
        className={`${rowClass(selected)} ${dropHere ? (drop.otherAccount ? "ring-2 ring-zinc-400" : "bg-blue-50 ring-2 ring-blue-500 dark:bg-blue-500/20") : ""}`}
        style={{ paddingLeft: `${(depth - 1) * 0.875 + 0.5}rem` }}
      >
        {hasChildren ? (
          <Chevron expanded={expanded} toggle />
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <Icon
          name={mailboxIcon(mailbox)}
          className="size-4 shrink-0"
          style={
            mailbox.color ? { color: mailbox.color.background } : undefined
          }
        />
        <span
          className={`min-w-0 flex-1 truncate ${badge !== undefined && mailbox.role !== "drafts" && mailbox.role !== "scheduled" && mailbox.role !== "snoozed" ? "font-semibold" : ""} ${node.match === false ? "text-zinc-400 dark:text-zinc-500" : ""}`}
        >
          <Highlighted text={mailbox.name} query={filter} />
        </span>
        {dropHere && (
          <span
            className={`shrink-0 rounded px-1.5 py-px text-[0.6875rem] font-semibold text-white ${drop.otherAccount ? "bg-zinc-500" : "bg-blue-600"}`}
          >
            {drop.otherAccount
              ? a.otherAccount
              : drop.category
                ? a.addCategoryHere
                : drop.copy
                  ? a.addLabelHere
                  : a.moveHere}
          </span>
        )}
        {badge !== undefined && (
          <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            <span className="sr-only">, </span>
            {badge}
            <span className="sr-only">
              {mailbox.role === "drafts"
                ? a.drafts(badge)
                : mailbox.role === "scheduled"
                  ? a.scheduled(badge)
                  : mailbox.role === "snoozed"
                    ? a.snoozed(badge)
                    : a.unread}
            </span>
          </span>
        )}
        {selected && menu && (
          // Mouse and touch only (keyboards have Shift+F10), so it stays
          // out of the tab order and out of the item's accessible name.
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            data-label-menu=""
            title={a.actionsFor(mailbox.name)}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            className="-my-1 grid size-6 shrink-0 place-items-center rounded text-zinc-500 hover:bg-zinc-300/60 hover:text-zinc-800 dark:hover:bg-zinc-700 dark:hover:text-zinc-100 pointer-coarse:size-11"
          >
            <Icon name="more" className="size-4" />
          </button>
        )}
      </div>
      {expanded &&
        children.map((child) => (
          <MailboxBranch
            key={child.mailbox.id}
            accountId={accountId}
            node={child}
            depth={depth + 1}
            parentKey={key}
            capabilities={capabilities}
          />
        ))}
    </>
  );
}

/** `text` with the part matching `query` marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const range = findFolded(text, query);
  if (!range) return text;
  const [start, end] = range;
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-yellow-200 text-inherit dark:bg-yellow-500/40">
        {text.slice(start, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}

function Chevron({
  expanded,
  toggle = false,
}: {
  expanded: boolean;
  toggle?: boolean;
}) {
  return (
    <span
      data-toggle={toggle ? "" : undefined}
      // On touch as high as the row and 44px wide, without moving the name.
      className="grid size-4 shrink-0 place-items-center text-zinc-400 pointer-coarse:-mx-2.5 pointer-coarse:-my-1 pointer-coarse:size-11"
    >
      <Icon
        name={expanded ? "chevron-down" : "chevron-right"}
        className="size-3.5"
      />
    </span>
  );
}

function rowClass(selected: boolean): string {
  return [
    "flex cursor-default items-center gap-2 rounded-md py-1 pr-2 text-sm select-none",
    "pointer-coarse:min-h-11 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500",
    selected
      ? "bg-blue-100 text-blue-900 dark:bg-blue-500/20 dark:text-blue-100"
      : "text-zinc-700 hover:bg-zinc-200/60 dark:text-zinc-300 dark:hover:bg-zinc-800",
  ].join(" ");
}
