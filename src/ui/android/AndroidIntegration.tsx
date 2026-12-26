import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { asAccountId, asMessageId, type AccountId } from "../../core/ids";
import { useFetchMailboxes } from "../../data/hooks";
import { unreadInbox, useMailSyncService } from "../../data/sync";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import type { AvailableRelease, MobileControls } from "../../platform/types";
import { useRouter, useUi, useUiStore } from "../../state/context";
import { deviceIdOf } from "../../state/device";
import { useScheduledMail, useSnoozedMail } from "../../data/scheduled";
import { useLater } from "../common/useLater";
import type { ComposeActions } from "../composer/useComposeActions";
import { hexColor, shareMailto } from "./helpers";

/** How often the app looks for a newer release (besides at start). */
const RELEASE_CHECK_MS = 24 * 60 * 60 * 1000;

/**
 * What the Android app does besides the web app's job: turns the
 * background check on or off with the notifications setting (with its
 * texts in the interface's language), writes a mail with what other apps
 * share, opens the message a notification is about, and says when a
 * newer release is out. Renders that bar (Android only).
 */
export function AndroidIntegration({ compose }: { compose: ComposeActions }) {
  const platform = usePlatform();
  const { mobile } = platform;
  const notifications = useUi((state) => state.settings.notifications);
  // Split Inboxes (an account found split is recorded as such).
  const focused = useUi((state) =>
    JSON.stringify(
      Object.entries(state.settings.focusedInbox)
        .filter(([, split]) => split)
        .map(([accountId]) => accountId)
        .sort(),
    ),
  );
  const store = useUiStore();
  const t = useT();
  const router = useRouter();
  const fetchMailboxes = useFetchMailboxes();
  const { composeFrom, attachFiles } = compose;

  useEffect(() => {
    void mobile
      ?.configureBackground({
        enabled: notifications,
        texts: {
          newMessages: t.android.newMessages,
          noSubject: t.common.noSubject,
          scheduledSent: t.schedule.sent("{subject}"),
          scheduledUnsure: t.schedule.unconfirmed("{subject}"),
          snoozeBack: t.snooze.backNotice("{subject}"),
        },
        device: deviceIdOf(store),
        focused: JSON.parse(focused) as string[],
      })
      .catch(() => undefined);
  }, [mobile, notifications, t, store, focused]);

  // What the app shows needs no notification from the background check: it
  // hears of it after every check of the app's own, and when the app is left.
  const queryClient = useQueryClient();
  const sync = useMailSyncService();
  useEffect(() => {
    if (!mobile) return;
    const checked = new Set<AccountId>();
    const tell = (accountId: AccountId, arrived: readonly string[] = []) => {
      const known = [...unreadInbox(queryClient, accountId), ...arrived];
      void mobile.synced(accountId, [...new Set(known)]).catch(() => undefined);
    };
    const stop = sync.onChecked((accountId, arrivals) => {
      checked.add(accountId);
      tell(
        accountId,
        arrivals?.messages.map((message) => message.id),
      );
    });
    const onVisibility = () => {
      if (document.hidden) for (const accountId of checked) tell(accountId);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mobile, sync, queryClient]);

  // Scheduled mail in Drafts goes out, and snoozed mail comes back, from a
  // background job when it's due.
  const { entries } = useScheduledMail();
  const snoozed = useSnoozedMail().entries;
  // Not the one being written: the job would send it half finished.
  const editing = useUi(({ composer }) =>
    composer?.schedule
      ? `${composer.accountId}|${composer.schedule.sendAt.toISOString()}`
      : undefined,
  );
  const sends = JSON.stringify([
    ...entries
      .filter(
        (entry) =>
          entry.scheduling === "drafts" &&
          `${entry.accountId}|${entry.message.sendAt}` !== editing,
      )
      .map((entry) => Date.parse(entry.message.sendAt)),
    ...snoozed.map((entry) => Date.parse(entry.message.snoozedUntil)),
  ]);
  useEffect(() => {
    if (!mobile) return;
    const times = JSON.parse(sends) as number[];
    void mobile.scheduleSends(times).catch(() => undefined);
  }, [mobile, sends]);

  // The status and navigation bars follow the theme (light, dark, system).
  useEffect(() => {
    if (!mobile) return;
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      const theme = root.getAttribute("data-theme");
      const dark = theme === "dark" || (theme !== "light" && system.matches);
      mobile.setTheme(
        dark,
        hexColor(getComputedStyle(document.body).backgroundColor),
      );
    };
    follow();
    const observer = new MutationObserver(follow);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    system.addEventListener("change", follow);
    return () => {
      observer.disconnect();
      system.removeEventListener("change", follow);
    };
  }, [mobile]);

  useEffect(
    () =>
      platform.onShare?.((shared) => {
        composeFrom(shareMailto(shared));
        if (shared.files.length > 0) attachFiles(shared.files);
      }),
    [platform, composeFrom, attachFiles],
  );

  useEffect(
    () =>
      platform.onOpen?.((target) => {
        const accountId = asAccountId(target.accountId);
        void fetchMailboxes(accountId)
          .then((mailboxes) => {
            const inbox = mailboxes.find((mailbox) => mailbox.role === "inbox");
            if (!inbox) return;
            router.navigate({
              accountId,
              mailboxId: inbox.id,
              ...(target.messageId === undefined
                ? {}
                : { messageId: asMessageId(target.messageId) }),
            });
          })
          .catch(() => undefined);
      }),
    [platform, fetchMailboxes, router],
  );

  return mobile ? <ReleaseBar mobile={mobile} /> : null;
}

/** Says when a newer release is out: looked for at start and once a day. */
function ReleaseBar({ mobile }: { mobile: MobileControls }) {
  const [release, setRelease] = useState<AvailableRelease | null>(null);
  const { hidden, later } = useLater(release?.version);
  const { openExternal } = usePlatform();
  const t = useT();
  const a = t.android;

  useEffect(() => {
    let stopped = false;
    const look = () => {
      mobile.checkForUpdate().then(
        (found) => {
          if (!stopped && found) setRelease(found);
        },
        // Offline, most likely: tomorrow again. (Settings says why.)
        () => undefined,
      );
    };
    look();
    const timer = setInterval(look, RELEASE_CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [mobile]);

  if (!release || hidden) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-950 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100"
    >
      <span className="min-w-0 flex-1">
        {a.releaseAvailable(release.version)}
      </span>
      <button
        type="button"
        onClick={() => {
          openExternal(release.url);
        }}
        className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700 pointer-coarse:min-h-11"
      >
        {a.download}
      </button>
      <button
        type="button"
        onClick={later}
        className="rounded-md px-3 py-1 hover:bg-blue-100 dark:hover:bg-blue-900 pointer-coarse:min-h-11"
      >
        {a.later}
      </button>
    </div>
  );
}
