import {
  skipToken,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useAccounts, useAuthStatus } from "../accounts/context";
import type { AuthSession } from "../auth/types";
import type {
  Calendar,
  CalendarAccess,
  CalendarEvent,
  CalendarProvider,
  DateRange,
  EventAttachment,
  EventColors,
  IcsSubscription,
  Rsvp,
  WriteOptions,
} from "../core/calendar";
import type { Message } from "../core/model";
import type { AccountId } from "../core/ids";
import type { CalendarServerInfo } from "../accounts/calendarServer";
import { useCalendarServerList, useCalendarServers } from "./calendarServers";
import { useUi } from "../state/context";
import { queryKeys } from "./keys";
import { pauseReloads } from "./reloads";

/** Creates the provider of an iCal subscription (wired up in `src/app`). */
export type IcsFactory = (subscription: IcsSubscription) => CalendarProvider;

/** The {@link IcsFactory}; without one, iCal subscriptions don't load. */
export const IcsFactoryContext = createContext<IcsFactory | null>(null);

/**
 * Where calendars come from: an account, an iCal subscription, or a
 * calendar-only server (CalDAV).
 */
export interface CalendarSource {
  /** The account id, `ics:<subscription id>`, or `caldav:<id>`. */
  readonly key: string;
  readonly kind: "account" | "ics" | "caldav";
  /** The account's address, the subscription's name, or the server's. */
  readonly label: string;
  readonly provider: CalendarProvider;
  readonly accountId?: AccountId;
  /** The account's session (account sources). */
  readonly auth?: AuthSession;
  readonly subscription?: IcsSubscription;
  /** The calendar server (calendar-only servers, and accounts that have one set up). */
  readonly server?: CalendarServerInfo;
}

/** An event with where it comes from. */
export interface PlacedEvent {
  readonly source: CalendarSource;
  readonly calendar: Calendar;
  readonly event: CalendarEvent;
  /** The colour it shows in: its own (or its first category's), else its calendar's. */
  readonly color: string;
}

/** The colour an event shows in, given the colours its source knows. */
export function colorOfEvent(
  event: CalendarEvent,
  calendar: Calendar,
  colors: EventColors | undefined,
): string {
  if (event.color !== undefined) return event.color;
  for (const id of event.colorIds ?? []) {
    const color = colors?.colors.find((entry) => entry.id === id)?.color;
    if (color !== undefined) return color;
  }
  return calendar.color;
}

/** One provider per subscription (address, name, colour), per factory. */
const icsProviders = new WeakMap<IcsFactory, Map<string, CalendarProvider>>();

/**
 * Calendar sources: every account with calendars, then calendar-only
 * servers, then iCal subscriptions.
 */
export function useCalendarSources(): readonly CalendarSource[] {
  const accounts = useAccounts();
  const subscriptions = useUi((state) => state.settings.icsCalendars);
  const factory = useContext(IcsFactoryContext);
  const serverSources = useCalendarServers();
  const servers = useCalendarServerList();
  return useMemo(() => {
    const byKey = new Map(servers.map((info) => [info.key, info]));
    const caldavSources = serverSources
      ? servers
          .filter((info) => info.key.startsWith("caldav:"))
          .map((info): CalendarSource => ({
            key: info.key,
            kind: "caldav",
            label: info.label,
            provider: serverSources.providerFor(info),
            server: info,
          }))
      : [];
    const icsSources = factory
      ? subscriptions.map((subscription): CalendarSource => {
          const cacheKey = `${subscription.id}\n${subscription.url}\n${subscription.name}\n${subscription.color}`;
          const cache =
            icsProviders.get(factory) ?? new Map<string, CalendarProvider>();
          icsProviders.set(factory, cache);
          let provider = cache.get(cacheKey);
          if (!provider) {
            provider = factory(subscription);
            cache.set(cacheKey, provider);
          }
          return {
            key: `ics:${subscription.id}`,
            kind: "ics",
            label: subscription.name,
            provider,
            subscription,
          };
        })
      : [];
    return [
      ...accounts.flatMap((handle): CalendarSource[] => {
        const server = byKey.get(handle.account.id);
        return handle.calendar
          ? [
              {
                key: handle.account.id,
                kind: "account",
                label: handle.account.email,
                provider: handle.calendar,
                accountId: handle.account.id,
                auth: handle.auth,
                ...(server ? { server } : {}),
              },
            ]
          : [];
      }),
      ...caldavSources,
      ...icsSources,
    ];
  }, [accounts, subscriptions, factory, servers, serverSources]);
}

const noSubscription = () => () => undefined;

/** Whether a source can load: signed in, and calendar access granted. */
export function useSourceState(source: CalendarSource | undefined): {
  readonly ready: boolean;
  readonly access: CalendarAccess;
} {
  const status = useAuthStatus(source?.auth);
  const access = useSyncExternalStore(
    source?.provider.subscribe ?? noSubscription,
    () => source?.provider.access() ?? "granted",
  );
  const signedIn = source?.auth === undefined || status === "signed-in";
  return {
    ready: source !== undefined && signedIn && access === "granted",
    access,
  };
}

/** The calendars of a source (none without one). */
export function useCalendarList(source: CalendarSource | undefined) {
  const { ready } = useSourceState(source);
  return useQuery({
    queryKey: queryKeys.calendars(source?.key ?? ""),
    queryFn:
      ready && source
        ? ({ signal }) => source.provider.listCalendars(signal)
        : skipToken,
    staleTime: 5 * 60_000,
    meta: { persist: true },
  });
}

/** Whether a calendar is ticked: the user's choice, else its default. */
export function isShown(
  choices: Readonly<Record<string, boolean>>,
  source: CalendarSource,
  calendar: Calendar,
): boolean {
  return choices[choiceKey(source, calendar)] ?? calendar.shownByDefault;
}

/** Key of a calendar in the settings' `calendarChoices`. */
export function choiceKey(source: CalendarSource, calendar: Calendar): string {
  return `${source.key}|${calendar.id}`;
}

/** Refresh interval of events: iCal files change rarely. */
const refreshMs = (source: CalendarSource) =>
  source.kind === "ics" ? 15 * 60_000 : 5 * 60_000;

/**
 * The event an invitation mail is about, from the account's calendar (or,
 * for providers that answer from the mail itself, from its `ics`).
 */
export function useInvitation(
  source: CalendarSource | undefined,
  uid: string | undefined,
  ics?: string,
) {
  const { ready } = useSourceState(source);
  return useQuery({
    queryKey: queryKeys.invitation(
      (source?.accountId ?? "") as AccountId,
      uid ?? "",
    ),
    queryFn:
      source && uid && ready
        ? ({ signal }) =>
            source.provider
              .findInvitation(uid, signal, ics)
              .then((event) => event ?? null)
        : skipToken,
    staleTime: 60_000,
  });
}

/** Variables of {@link useRespond}. */
export interface RespondVariables {
  readonly source: CalendarSource;
  readonly event: CalendarEvent;
  readonly response: Rsvp;
  /** The answer was saved, but the organizer couldn't be told. */
  readonly onUnsent?: WriteOptions["onUnsent"];
}

/** Sets an answer on every cached copy of the event (lists and invitation lookups). */
function patchEvent(
  queryClient: QueryClient,
  source: CalendarSource,
  event: CalendarEvent,
  change: (cached: CalendarEvent) => CalendarEvent,
) {
  const same = (cached: CalendarEvent) =>
    cached.id === event.id ||
    (event.uid !== undefined && !event.recurring && cached.uid === event.uid);
  queryClient.setQueriesData<readonly CalendarEvent[]>(
    { queryKey: queryKeys.calendarEvents(source.key) },
    (events) =>
      events?.map((cached) => (same(cached) ? change(cached) : cached)),
  );
  if (source.accountId && event.uid)
    queryClient.setQueryData<CalendarEvent | null>(
      queryKeys.invitation(source.accountId, event.uid),
      (cached) => (cached && same(cached) ? change(cached) : cached),
    );
}

/**
 * Answers an invitation, optimistically: every cached copy shows the new
 * answer at once and goes back if the provider refuses.
 */
export function useRespond() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ source, event, response, onUnsent }: RespondVariables) =>
      source.provider.respond(event, response, onUnsent ? { onUnsent } : {}),
    onMutate: async ({ source, event, response }) => {
      const resume = await pauseReloads(
        queryClient,
        queryKeys.calendarSource(source.key),
      );
      patchEvent(queryClient, source, event, (cached) =>
        withAnswer(cached, response),
      );
      return { resume };
    },
    onError: (_error, { source, event }) => {
      patchEvent(queryClient, source, event, (cached) =>
        withAnswer(cached, event.myResponse),
      );
    },
    onSuccess: async (updated, { source, event }) => {
      patchEvent(queryClient, source, event, (cached) => ({
        ...cached,
        ...(updated.myResponse ? { myResponse: updated.myResponse } : {}),
        attendees: updated.attendees,
      }));
      // An invitation from a mail is in the calendar now.
      if (event.inCalendar === false) {
        if (source.accountId && event.uid)
          queryClient.setQueryData(
            queryKeys.invitation(source.accountId, event.uid),
            updated,
          );
        await queryClient.invalidateQueries({
          queryKey: queryKeys.calendarEvents(source.key),
        });
      }
    },
    onSettled: (_data, _error, _variables, context) => {
      context?.resume();
    },
  });
}

/**
 * Takes a guest's answer mail into your event, where the provider does
 * that itself (calendar servers that don't schedule). Resolves to the
 * updated event, `null` if there was nothing to take in.
 */
export function useAppliedReply(
  source: CalendarSource | undefined,
  message: Message,
) {
  const ics = message.invitation?.ics;
  const sender = message.from?.address;
  const { ready } = useSourceState(source);
  const queryClient = useQueryClient();
  const apply = source?.provider.applyReply?.bind(source.provider);
  return useQuery({
    queryKey: queryKeys.invitation(
      (source?.accountId ?? "") as AccountId,
      // Every answer counts, not just the first one to the event.
      `reply:${message.id}`,
    ),
    queryFn:
      source && apply && ics && sender && ready
        ? async ({ signal }) => {
            const updated = await apply(ics, sender, signal);
            if (updated)
              await queryClient.invalidateQueries({
                queryKey: queryKeys.calendarEvents(source.key),
              });
            return updated ?? null;
          }
        : skipToken,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The event with your answer (`undefined`: none, not even an open one). */
function withAnswer(
  event: CalendarEvent,
  response: CalendarEvent["myResponse"],
): CalendarEvent {
  const { myResponse: _before, ...rest } = event;
  return response === undefined ? rest : { ...rest, myResponse: response };
}

/** What a source can do right now. */
export interface SourceStatus {
  readonly source: CalendarSource;
  /** Signed in (or no sign-in needed). */
  readonly signedIn: boolean;
  readonly access: CalendarAccess;
  /** Its calendars, once loaded. */
  readonly calendars: readonly Calendar[] | undefined;
  /** Why its calendars or events didn't load. */
  readonly error: unknown;
  readonly pending: boolean;
}

/** All sources' sign-in and access state, as one snapshot. */
function useSourceStates(
  sources: readonly CalendarSource[],
): readonly { signedIn: boolean; access: CalendarAccess }[] {
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const unsubscribes = sources.flatMap((source) => [
        source.provider.subscribe(listener),
        ...(source.auth ? [source.auth.subscribe(listener)] : []),
      ]);
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    [sources],
  );
  const signature = useSyncExternalStore(subscribe, () =>
    sources
      .map(
        (source) =>
          `${source.auth === undefined || source.auth.status === "signed-in" ? "1" : "0"}${source.provider.access()}`,
      )
      .join(","),
  );
  return useMemo(
    () =>
      signature
        .split(",")
        .filter(Boolean)
        .map((entry) => ({
          signedIn: entry.startsWith("1"),
          access: entry.slice(1) as CalendarAccess,
        })),
    [signature],
  );
}

/** A ticked calendar with where it comes from. */
export interface ShownCalendar {
  readonly source: CalendarSource;
  readonly calendar: Calendar;
}

/** Each source's state and calendars, and which of them are ticked. */
export function useShownCalendars() {
  const sources = useCalendarSources();
  const states = useSourceStates(sources);
  const choices = useUi((state) => state.settings.calendarChoices);
  const ready = (index: number) =>
    states[index]?.signedIn === true && states[index].access === "granted";

  const lists = useQueries({
    queries: sources.map((source, index) => ({
      queryKey: queryKeys.calendars(source.key),
      queryFn: ready(index)
        ? ({ signal }: { signal: AbortSignal }) =>
            source.provider.listCalendars(signal)
        : skipToken,
      staleTime: 5 * 60_000,
      meta: { persist: true },
    })),
  });

  const shown = sources.flatMap((source, index): ShownCalendar[] =>
    ready(index)
      ? (lists[index]?.data ?? [])
          .filter((calendar) => isShown(choices, source, calendar))
          .map((calendar) => ({ source, calendar }))
      : [],
  );
  const statuses = sources.map((source, index): SourceStatus => ({
    source,
    signedIn: states[index]?.signedIn ?? false,
    access: states[index]?.access ?? "granted",
    calendars: lists[index]?.data,
    error: lists[index]?.error ?? null,
    pending: ready(index) && lists[index]?.isPending === true,
  }));
  return { sources, statuses, shown };
}

/** The events of each of these calendars in a range (one query per calendar). */
export function useEventsOf(shown: readonly ShownCalendar[], range: DateRange) {
  return useQueries({
    queries: shown.map(({ source, calendar }) => ({
      queryKey: queryKeys.events(source.key, calendar.id, range),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        source.provider.listEvents([calendar.id], range, signal),
      staleTime: 60_000,
      refetchInterval: refreshMs(source),
      meta: { persist: true },
    })),
  });
}

/**
 * The colours (or categories) events can have, by their source's key (only
 * of sources that can load, once they have).
 */
export function useEventColors(
  sources: readonly CalendarSource[],
): ReadonlyMap<string, EventColors> {
  const states = useSourceStates(sources);
  const lists = useQueries({
    queries: sources.map((source, index) => ({
      queryKey: queryKeys.eventColors(source.key),
      queryFn:
        states[index]?.signedIn === true && states[index].access === "granted"
          ? ({ signal }: { signal: AbortSignal }) =>
              source.provider.listColors(signal)
          : skipToken,
      staleTime: 5 * 60_000,
      meta: { persist: true },
    })),
  });
  return new Map(
    sources.flatMap((source, index) => {
      const colors = lists[index]?.data;
      return colors ? [[source.key, colors] as const] : [];
    }),
  );
}

/** The files of an event that has some, for its details. */
export function useEventFiles({ source, event }: PlacedEvent) {
  const { attachments } = source.provider;
  return useQuery({
    queryKey: queryKeys.eventFiles(source.key, event.id),
    queryFn:
      attachments && event.hasAttachments
        ? ({ signal }) => attachments.list(event, signal)
        : skipToken,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * Loads the bytes of an event's file. Memory only; kept for a few minutes,
 * like mail attachments.
 */
export function useLoadEventFile({
  source,
  event,
}: PlacedEvent): (file: EventAttachment) => Promise<Blob> {
  const queryClient = useQueryClient();
  return (file) => {
    const { attachments } = source.provider;
    if (!attachments)
      return Promise.reject(new Error("This calendar has no attachments."));
    return queryClient.query({
      queryKey: queryKeys.eventFile(source.key, event.id, file.id),
      queryFn: ({ signal }) => attachments.load(event, file, signal),
      staleTime: Infinity,
      gcTime: 5 * 60_000,
    });
  };
}

/** Whether files can be added to a source's events (Google asks for Drive first). */
export function useFileAccess(
  source: CalendarSource | undefined,
): CalendarAccess {
  return useSyncExternalStore(
    source?.provider.subscribe ?? noSubscription,
    () => source?.provider.attachments?.access?.() ?? "granted",
  );
}

/**
 * Everything the calendar shows for a range: each source's state and
 * calendars, and the events of the ticked calendars.
 */
export function useCalendarData(range: DateRange) {
  const { sources, statuses: states, shown } = useShownCalendars();
  const eventQueries = useEventsOf(shown, range);
  const colors = useEventColors(sources);

  const events: PlacedEvent[] = shown.flatMap(({ source, calendar }, index) =>
    (eventQueries[index]?.data ?? []).map((event) => ({
      source,
      calendar,
      event,
      color: colorOfEvent(event, calendar, colors.get(source.key)),
    })),
  );
  const statuses = states.map((status): SourceStatus => {
    const own = shown
      .map((entry, at) => ({ entry, query: eventQueries[at] }))
      .filter(({ entry }) => entry.source === status.source);
    return {
      ...status,
      error:
        status.error ??
        own.find(({ query }) => query?.error)?.query?.error ??
        null,
      pending:
        status.pending || own.some(({ query }) => query?.isPending === true),
    };
  });
  return {
    statuses,
    events,
    pending: statuses.some((status) => status.pending),
  };
}
