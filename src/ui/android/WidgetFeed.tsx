import { useEffect, useRef } from "react";
import { useAccounts, useSignedIn } from "../../accounts/context";
import { inboxListOf, isSplit } from "../../core/focus";
import { upcomingRange } from "../../core/reminders";
import {
  useEventColors,
  useEventsOf,
  useShownCalendars,
} from "../../data/calendar";
import {
  messageListOptions,
  useMailboxesOf,
  useNotWhileMutating,
} from "../../data/hooks";
import { useInfiniteLists } from "../../data/infiniteLists";
import { useT } from "../../i18n/context";
import type {
  WaitingSource,
  WidgetControls,
  WidgetFeed as Feed,
} from "../../platform/types";
import { useUi } from "../../state/context";
import { useAccountColors } from "../accounts/accountColors";
import { useNow } from "../calendar/useNow";
import { usePresentWidgets } from "./usePresentWidgets";
import { loaderOf, widgetEvents, widgetMail } from "./widgetFeed";

/** Changes that come quickly one after the other are handed over together. */
const SETTLE_MS = 2000;

/**
 * Keeps the home screen widgets at what the app shows: the accounts, their
 * colours and the ticked calendars always (a new widget can fill itself
 * then), mail and events only for the widgets there are. Renders nothing.
 */
export function WidgetFeed({ widgets }: { widgets: WidgetControls }) {
  const present = usePresentWidgets(widgets);
  const t = useT();
  const theme = useUi((state) => state.theme);
  const handles = useAccounts();
  const signedIn = useSignedIn(handles);
  const colors = useAccountColors();

  // Every account's Inbox, as single messages also in conversation view.
  const mailboxes = useMailboxesOf(handles, signedIn);
  const focusedInbox = useUi((state) => state.settings.focusedInbox);
  const quiet = useNotWhileMutating();
  const inboxes = handles.map((handle) => {
    const { id } = handle.account;
    const boxes = mailboxes.get(id)?.data;
    const setting = focusedInbox[id];
    return {
      handle,
      inbox: boxes && inboxListOf(boxes, setting),
      // Until its mailboxes are known: an account found split has the setting.
      focused: boxes ? isSplit(boxes, setting) : setting === true,
    };
  });
  const listed = inboxes.flatMap(({ handle, inbox }) =>
    present?.mail && inbox ? [{ handle, inbox }] : [],
  );
  const lists = useInfiniteLists(
    listed.map(({ handle, inbox }) => ({
      ...quiet,
      ...messageListOptions(
        handle.account.id,
        signedIn.has(handle.account.id) ? handle : undefined,
        { mailboxId: inbox.id, order: "newest" },
      ),
    })),
  );

  const { sources, statuses, shown } = useShownCalendars();
  const eventColors = useEventColors(present?.agenda ? sources : []);
  const events = useEventsOf(
    present?.agenda ? shown : [],
    upcomingRange(useNow().getTime()),
  );

  const feed: Feed = {
    look: { language: t.language, theme },
    mail: inboxes.map(({ handle, inbox, focused }) => {
      const { id, email } = handle.account;
      const pages =
        lists[listed.findIndex((entry) => entry.handle === handle)]?.data
          ?.pages;
      const rows = pages
        ? widgetMail(pages.flatMap((page) => page.items))
        : null;
      return {
        key: id,
        email,
        color: colors.get(id) ?? "",
        focused,
        unread:
          inbox?.counts?.unread ??
          rows?.filter((row) => row.unread).length ??
          0,
        rows,
        signIn: !signedIn.has(id),
      };
    }),
    calendars: shown.map(({ source, calendar }, index) => {
      const loaded = events[index]?.data;
      return {
        source: source.key,
        label: source.label,
        id: calendar.id,
        color: calendar.color,
        loader: loaderOf(
          source,
          handles.find((handle) => handle.account.id === source.accountId)
            ?.account.type,
        ),
        events: loaded
          ? widgetEvents(loaded, calendar, eventColors.get(source.key))
          : null,
        signIn: false,
      };
    }),
  };
  const waiting = statuses.flatMap((status): WaitingSource[] =>
    !status.signedIn || (status.access === "granted" && !status.calendars)
      ? [{ source: status.source.key, signIn: !status.signedIn }]
      : [],
  );

  // As text: rendering makes new objects each time, but rarely new content.
  const content = JSON.stringify([feed, waiting]);
  const state = present && `${String(present.mail)} ${String(present.agenda)}`;
  const sent = useRef("");
  useEffect(() => {
    if (state === null) return;
    const id = `${state}\n${content}`;
    const send = () => {
      if (sent.current === id) return;
      sent.current = id;
      const [what, unknown] = JSON.parse(content) as [Feed, WaitingSource[]];
      widgets.feed(what, unknown).catch(() => {
        // The next change tries again.
        if (sent.current === id) sent.current = "";
      });
    };
    const timer = setTimeout(send, SETTLE_MS);
    // The app is left for the home screen, where the widgets are: now.
    const onVisibility = () => {
      if (document.hidden) send();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [widgets, state, content]);

  return null;
}
