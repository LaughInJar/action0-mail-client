import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useAccounts } from "../../accounts/context";
import { inboxListOf } from "../../core/focus";
import { findMailbox } from "../../data/hooks";
import { useAppPart, useRoute, useRouter, useUi } from "../../state/context";
import type { Breakpoint } from "./useBreakpoint";
import { useMailboxList } from "../common/mailboxNames";
import { ALL_INBOXES_FROM, combinedRoute } from "../mailboxes/allInboxes";
import { unifiedRoleOf } from "../../data/unified";

/**
 * Picks a sensible place when the URL doesn't name one:
 * - wide and medium screens open the first account's inbox right away (All
 *   inboxes, with several accounts);
 * - phones also open it on start, but as a new history entry on top of the
 *   folder tree, so Back leads to the folders.
 * Routes to accounts that no longer exist are reset; All inboxes moves on
 * to another account, or to the one account left. A mailbox that goes away
 * while it's open (deleted with its parent, or elsewhere) gives way to the
 * Inbox.
 */
export function useNavigationDefaults(breakpoint: Breakpoint): void {
  const route = useRoute();
  const part = useAppPart();
  const router = useRouter();
  const accounts = useAccounts();
  const queryClient = useQueryClient();
  const several = accounts.length >= ALL_INBOXES_FROM;
  const startedAtRoot = useRef(route === null);
  const firstAccountId = accounts[0]?.account.id;
  const { data: mailboxes } = useMailboxList(
    route === null ? firstAccountId : undefined,
  );
  const { data: around } = useMailboxList(route?.accountId);
  /** The open mailbox, once it was listed. */
  const listed = useRef<string | null>(null);
  // Renaming can give a mailbox another id; the open one then moves along.
  const changing = useIsMutating() > 0;
  const routeSetting = useUi((state) =>
    route === null ? undefined : state.settings.focusedInbox[route.accountId],
  );
  const focusSetting = useUi((state) =>
    firstAccountId === undefined
      ? undefined
      : state.settings.focusedInbox[firstAccountId],
  );

  useEffect(() => {
    if (route === null || route.unified || !around) return;
    const open = `${route.accountId} ${route.mailboxId}`;
    if (findMailbox(around, route.mailboxId)) {
      listed.current = open;
      return;
    }
    if (changing || listed.current !== open) return;
    listed.current = null;
    const inbox = inboxListOf(around, routeSetting);
    router.navigate(
      inbox ? { accountId: route.accountId, mailboxId: inbox.id } : null,
      { replace: true },
    );
  }, [route, around, changing, routeSetting, router]);

  useEffect(() => {
    // The calendar or the contacts are open: mail has no route meanwhile.
    if (part !== "mail") return;
    if (route !== null) {
      startedAtRoot.current = false;
      if (!accounts.some((handle) => handle.account.id === route.accountId)) {
        const elsewhere =
          route.unified && several
            ? combinedRoute(
                queryClient,
                accounts.map((handle) => handle.account.id),
                null,
                unifiedRoleOf(route),
              )
            : undefined;
        router.navigate(elsewhere ?? null, { replace: true });
      } else if (route.unified && !several) {
        // One account left: its own mailbox of that kind.
        router.navigate(
          { accountId: route.accountId, mailboxId: route.mailboxId },
          { replace: true },
        );
      }
      return;
    }
    if (firstAccountId === undefined || !mailboxes) return;
    const inbox =
      mailboxes.find((mailbox) => mailbox.role === "inbox") ??
      mailboxes.find((mailbox) => mailbox.selectable);
    if (!inbox) return;
    // One account with a split Inbox starts on Focused.
    const start = several
      ? inbox
      : (inboxListOf(mailboxes, focusSetting) ?? inbox);
    const target = {
      accountId: firstAccountId,
      mailboxId: start.id,
      ...(several && inbox.role === "inbox" ? { unified: true as const } : {}),
    };
    if (breakpoint !== "narrow") {
      router.navigate(target, { replace: true });
    } else if (startedAtRoot.current) {
      startedAtRoot.current = false;
      router.navigate(target);
    }
  }, [
    route,
    part,
    router,
    accounts,
    firstAccountId,
    mailboxes,
    breakpoint,
    several,
    queryClient,
    focusSetting,
  ]);
}
