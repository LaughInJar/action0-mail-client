import type { ScopedSession } from "../../auth/types";
import {
  asCalendarId,
  asEventId,
  repeatFixedError,
  timeOf,
  type Attendee,
  type Calendar,
  type CalendarAccess,
  type CalendarEvent,
  type CalendarId,
  type CalendarProvider,
  type DateRange,
  type DraftFile,
  type EditableEvent,
  type EventAttachment,
  type EventAttachments,
  type EventChange,
  type EventChanges,
  type EventColors,
  type EventDraft,
  type EventTime,
  type FileProblem,
  type RespondOptions,
  type ResponseStatus,
  type Rsvp,
  type SeriesScope,
  type ShowAs,
  type WriteOptions,
} from "../../core/calendar";
import { isMailError, MailError } from "../../core/errors";
import { GOOGLE_COLORS } from "../../core/eventColors";
import type { EmailAddress } from "../../core/model";
import {
  dayOf,
  moveLike,
  repeatOf,
  retimeRule,
  ruleOf,
  splitRule,
  splitSeries,
} from "../../core/recurrence";
import { localZone } from "../../core/timeZones";
import { notShared, type GoogleDrive } from "./drive";
import type { GmailHttp } from "./http";

/** Base URL of the Google Calendar API. */
export const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3/";

/**
 * Calendar access: the list of calendars, and reading and changing events
 * (needed to answer invitations). Asked for on demand, never required.
 */
export const CALENDAR_SCOPES: readonly string[] = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

interface GooglePerson {
  readonly email?: string;
  readonly displayName?: string;
  readonly self?: boolean;
}

interface GoogleAttendee extends GooglePerson {
  readonly responseStatus?: string;
  readonly optional?: boolean;
  readonly resource?: boolean;
  readonly organizer?: boolean;
}

interface GoogleTime {
  readonly date?: string;
  readonly dateTime?: string;
  readonly timeZone?: string;
}

interface GoogleConference {
  readonly entryPoints?: readonly {
    readonly entryPointType?: string;
    readonly uri?: string;
  }[];
  readonly createRequest?: unknown;
}

/** The fields of Google's event resource that action0 reads. */
export interface GoogleEvent {
  readonly id: string;
  readonly status?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
  readonly start?: GoogleTime;
  readonly end?: GoogleTime;
  readonly organizer?: GooglePerson;
  readonly attendees?: readonly GoogleAttendee[];
  readonly recurringEventId?: string;
  readonly originalStartTime?: GoogleTime;
  readonly recurrence?: readonly string[];
  readonly iCalUID?: string;
  readonly htmlLink?: string;
  readonly hangoutLink?: string;
  readonly conferenceData?: GoogleConference;
  readonly reminders?: GoogleReminders;
  /** One of the 11 event colours ("1"–"11"); absent: the calendar's. */
  readonly colorId?: string;
  /** `transparent`: free; `opaque` (the default): busy. */
  readonly transparency?: string;
  readonly attachments?: readonly GoogleAttachment[];
}

/** A file in Drive (or an add-on's link) attached to an event. */
interface GoogleAttachment {
  readonly fileUrl?: string;
  readonly fileId?: string;
  readonly title?: string;
  readonly mimeType?: string;
}

/** A reminder: `popup` (on screen) or `email`. */
interface GoogleReminder {
  readonly method?: string;
  readonly minutes?: number;
}

/** An event's reminders: the calendar's defaults, or its own. */
interface GoogleReminders {
  readonly useDefault?: boolean;
  readonly overrides?: readonly GoogleReminder[];
}

interface GoogleCalendarListEntry {
  readonly id: string;
  readonly summary?: string;
  readonly summaryOverride?: string;
  readonly backgroundColor?: string;
  readonly primary?: boolean;
  readonly selected?: boolean;
  readonly accessRole?: string;
  readonly conferenceProperties?: {
    readonly allowedConferenceSolutionTypes?: readonly string[];
  };
  readonly defaultReminders?: readonly GoogleReminder[];
}

interface GooglePage<T> {
  readonly items?: readonly T[];
  readonly nextPageToken?: string;
  /** Event lists: the calendar's default reminders. */
  readonly defaultReminders?: readonly GoogleReminder[];
}

/** Minutes of the on-screen reminders among `reminders`. */
function popups(reminders: readonly GoogleReminder[] | undefined): number[] {
  return (reminders ?? [])
    .filter((reminder) => reminder.method === "popup")
    .flatMap((reminder) =>
      reminder.minutes === undefined ? [] : [reminder.minutes],
    );
}

/** An event's on-screen reminders, with the calendar's `defaults`. */
function remindersOf(
  event: GoogleEvent,
  defaults: readonly GoogleReminder[] | undefined,
): number[] {
  const reminders = event.reminders;
  return reminders === undefined || reminders.useDefault === true
    ? popups(defaults)
    : popups(reminders.overrides);
}

/**
 * An event's reminders by email (its own, or the calendar's `defaults`):
 * action0 doesn't show them, but keeps them.
 */
function emailReminders(
  event: GoogleEvent,
  defaults: readonly GoogleReminder[] | undefined,
): GoogleReminder[] {
  const own =
    event.reminders?.useDefault === false
      ? event.reminders.overrides
      : defaults;
  return (own ?? []).filter((reminder) => reminder.method === "email");
}

/** Reminders to store: these on-screen ones, and the email ones the event had. */
function reminderBody(
  minutes: readonly number[],
  email: readonly GoogleReminder[] = [],
): GoogleReminders {
  return {
    useDefault: false,
    overrides: [
      ...[...new Set(minutes)].map((m) => ({ method: "popup", minutes: m })),
      ...email,
    ],
  };
}

/** What Google allows per event, by email ones included. */
const MAX_REMINDERS = 5;

/** What Google allows per event. */
const MAX_FILES = 25;

/** Files of an event together: Drive takes more, mails to guests don't. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const attachmentId = (attachment: GoogleAttachment) =>
  attachment.fileId ?? attachment.fileUrl ?? "";

/** An event's files, as links to Drive. */
function filesOf(event: GoogleEvent): EventAttachment[] {
  return (event.attachments ?? []).map((attachment) => ({
    id: attachmentId(attachment),
    name: attachment.title ?? "",
    mimeType: attachment.mimeType ?? "",
    url: attachment.fileUrl ?? "",
  }));
}

const showAsOf = (event: GoogleEvent): ShowAs =>
  event.transparency === "transparent" ? "free" : "busy";

const transparencyOf = (showAs: ShowAs) =>
  showAs === "free" ? "transparent" : "opaque";

const enc = encodeURIComponent;

/** Event ids are unique per calendar only: `<calendar>/<event>`. */
function eventIdOf(calendarId: string, eventId: string): string {
  return `${enc(calendarId)}/${eventId}`;
}

function splitEventId(id: string): { calendarId: string; eventId: string } {
  const slash = id.indexOf("/");
  return {
    calendarId: decodeURIComponent(id.slice(0, slash)),
    eventId: id.slice(slash + 1),
  };
}

function person(value: GooglePerson | undefined): EmailAddress | undefined {
  if (!value?.email) return undefined;
  const name = value.displayName?.trim();
  return name ? { name, address: value.email } : { address: value.email };
}

function response(value: string | undefined): ResponseStatus {
  return value === "accepted" || value === "tentative" || value === "declined"
    ? value
    : "needsAction";
}

function time(value: GoogleTime | undefined): EventTime {
  if (value?.date) return { date: value.date };
  return {
    dateTime: new Date(value?.dateTime ?? 0).toISOString(),
    ...(value?.timeZone ? { timeZone: value.timeZone } : {}),
  };
}

/**
 * A Google event as a {@link CalendarEvent}; `defaults` are its calendar's
 * default reminders (what `useDefault` means).
 */
export function toCalendarEvent(
  calendarId: string,
  event: GoogleEvent,
  defaults?: readonly GoogleReminder[],
): CalendarEvent {
  const reminders = remindersOf(event, defaults);
  const attendees: Attendee[] = (event.attendees ?? []).flatMap((attendee) => {
    const address = person(attendee);
    return address
      ? [
          {
            address,
            response: response(attendee.responseStatus),
            ...(attendee.optional ? { optional: true } : {}),
            ...(attendee.resource ? { resource: true } : {}),
          },
        ]
      : [];
  });
  const me = (event.attendees ?? []).find((attendee) => attendee.self);
  const organizer = person(event.organizer);
  const video = event.conferenceData?.entryPoints?.find(
    (entry) => entry.entryPointType === "video",
  )?.uri;
  const meetingUrl = video ?? event.hangoutLink;
  const description = event.description?.trim();
  const color = GOOGLE_COLORS.find(({ id }) => id === event.colorId)?.color;
  return {
    id: asEventId(eventIdOf(calendarId, event.id)),
    calendarId: asCalendarId(calendarId),
    title: event.summary ?? "",
    start: time(event.start),
    end: time(event.end),
    ...(event.location ? { location: event.location } : {}),
    // Google keeps descriptions as (simple) HTML.
    ...(description ? { description: { html: description } } : {}),
    ...(meetingUrl ? { meetingUrl } : {}),
    ...(organizer ? { organizer } : {}),
    attendees,
    ...(me && !me.organizer && event.organizer?.self !== true
      ? { myResponse: response(me.responseStatus) }
      : {}),
    status:
      event.status === "cancelled"
        ? "cancelled"
        : event.status === "tentative"
          ? "tentative"
          : "confirmed",
    recurring:
      event.recurringEventId !== undefined || event.recurrence !== undefined,
    ...(event.recurringEventId ? { seriesId: event.recurringEventId } : {}),
    organizedByMe: !event.organizer || event.organizer.self === true,
    ...(event.colorId ? { colorIds: [event.colorId] } : {}),
    ...(color ? { color } : {}),
    ...(showAsOf(event) === "free" ? { showAs: "free" as const } : {}),
    ...(event.attachments?.length ? { hasAttachments: true as const } : {}),
    ...(reminders.length > 0 ? { reminders } : {}),
    ...(event.iCalUID ? { uid: event.iCalUID } : {}),
    ...(event.htmlLink ? { webLink: event.htmlLink } : {}),
  };
}

/** Query of changes: whether guests hear about it, Meet requests, and files. */
function writeParams(options: WriteOptions): string {
  return `conferenceDataVersion=1&supportsAttachments=true&sendUpdates=${options.notify ? "all" : "none"}`;
}

/** What a new event copied from `event` keeps. */
function copyOf(event: GoogleEvent): Record<string, unknown> {
  return {
    summary: event.summary ?? "",
    start: event.start,
    end: event.end,
    ...(event.location ? { location: event.location } : {}),
    ...(event.description ? { description: event.description } : {}),
    ...(event.attendees ? { attendees: event.attendees } : {}),
    ...(event.recurrence ? { recurrence: event.recurrence } : {}),
    ...(event.conferenceData ? { conferenceData: event.conferenceData } : {}),
    ...(event.reminders ? { reminders: event.reminders } : {}),
    ...lookOf(event),
  };
}

/** What the user set about an event for themselves, and its files. */
function lookOf(event: GoogleEvent): Record<string, unknown> {
  return {
    ...(event.colorId ? { colorId: event.colorId } : {}),
    ...(event.transparency ? { transparency: event.transparency } : {}),
    ...(event.attachments ? { attachments: event.attachments } : {}),
  };
}

/** Google refuses calendar requests without the calendar scopes with a 403. */
function accessError(error: unknown): unknown {
  if (
    isMailError(error) &&
    error.status === 403 &&
    /insufficient|scope/i.test(error.message)
  )
    return new MailError("unavailable", "Calendar access isn't allowed yet.", {
      status: 403,
      cause: error,
      reason: "calendarAccessNeeded",
    });
  return error;
}

/** Google's form of an event time; timed ones carry their zone (repeats need it). */
function googleTime(value: EventTime): GoogleTime {
  if ("date" in value) return { date: value.date };
  return {
    dateTime: value.dateTime,
    timeZone: value.timeZone ?? localZone(),
  };
}

/**
 * An event time for a `PATCH`: Google merges times field by field, so the
 * ones that don't apply any more have to be cleared (a time left next to a
 * date is refused).
 */
function wholeTime(value: GoogleTime | undefined): Record<string, unknown> {
  return {
    date: value?.date ?? null,
    dateTime: value?.dateTime ?? null,
    timeZone: value?.timeZone ?? null,
  };
}

/** A new event id (Google allows choosing one: base32hex, 5–1024 characters). */
function newEventId(): string {
  const digits = "0123456789abcdefghijklmnopqrstuv";
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  return Array.from(bytes, (byte) => digits[byte % 32]).join("");
}

/** A request for a new Google Meet. */
function meetRequest(): GoogleConference {
  return {
    createRequest: {
      requestId: crypto.randomUUID(),
      conferenceSolutionKey: { type: "hangoutsMeet" },
    },
  };
}

/** The guests of a draft as Google attendees, keeping what Google knows about those already invited. */
function attendeesFor(
  guests: readonly EmailAddress[],
  current: readonly GoogleAttendee[] = [],
): GoogleAttendee[] {
  const known = new Map(
    current.map((attendee) => [attendee.email?.toLowerCase(), attendee]),
  );
  const keep = current.filter(
    (attendee) => attendee.self === true || attendee.resource === true,
  );
  const taken = new Set(keep.map((attendee) => attendee.email?.toLowerCase()));
  return [
    ...keep,
    ...guests
      .filter((guest) => !taken.has(guest.address.toLowerCase()))
      .map(
        (guest): GoogleAttendee =>
          known.get(guest.address.toLowerCase()) ?? {
            email: guest.address,
            ...(guest.name ? { displayName: guest.name } : {}),
          },
      ),
  ];
}

/** The fields of an event that action0 changes, as Google has them now (for undo). */
function snapshotOf(event: GoogleEvent): Record<string, unknown> {
  return {
    summary: event.summary ?? "",
    start: wholeTime(event.start),
    end: wholeTime(event.end),
    location: event.location ?? "",
    description: event.description ?? "",
    attendees: event.attendees ?? [],
    recurrence: event.recurrence ?? null,
    conferenceData: event.conferenceData ?? null,
    reminders: event.reminders ?? { useDefault: true },
    colorId: event.colorId ?? null,
    transparency: event.transparency ?? "opaque",
    attachments: event.attachments ?? [],
  };
}

/** The guests among `guests` who aren't invited to `event` yet (addresses). */
function newGuests(
  guests: readonly EmailAddress[] | undefined,
  event?: GoogleEvent,
): string[] {
  const invited = new Set(
    event?.attendees?.map((attendee) => attendee.email?.toLowerCase()),
  );
  return (guests ?? [])
    .map((guest) => guest.address)
    .filter((address) => !invited.has(address.toLowerCase()));
}

/** True if a Google event has a video call it created (Meet). */
function hasConference(event: GoogleEvent): boolean {
  return (
    event.conferenceData?.entryPoints !== undefined ||
    event.conferenceData?.createRequest !== undefined
  );
}

/** Both are the same moment (or day). */
function sameTime(
  a: GoogleTime | undefined,
  b: GoogleTime | undefined,
): boolean {
  return timeOf(time(a)) === timeOf(time(b));
}

/** Files uploaded and shared for a change that is about to be written. */
interface ReadyFiles {
  /** All files the event has then. */
  readonly attachments: readonly GoogleAttachment[];
  /** Writes the change; if that fails, the files go away again. */
  readonly with: <T>(write: () => Promise<T>) => Promise<T>;
  /** Moves new files to Drive's trash and stops sharing the others. */
  readonly discard: () => Promise<void>;
}

/**
 * {@link CalendarProvider} for a Google account (Calendar API v3). Access is
 * optional: it needs {@link CALENDAR_SCOPES}, which the account grants with
 * "Allow calendar" (or while connecting).
 */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly canRespond = true;
  readonly canEdit = true;
  readonly guestNotices = "ask";
  readonly maxReminders = MAX_REMINDERS;
  readonly showAsOptions: readonly ShowAs[] = ["busy", "free"];
  readonly attachments: EventAttachments;
  readonly #http: GmailHttp;
  readonly #session: ScopedSession;
  readonly #drive: GoogleDrive;

  /**
   * @param http Client for {@link CALENDAR_API_BASE}.
   * @param session The account's session, for on-demand calendar scopes.
   * @param drive Where events' files go.
   */
  constructor(http: GmailHttp, session: ScopedSession, drive: GoogleDrive) {
    this.#http = http;
    this.#session = session;
    this.#drive = drive;
    this.attachments = {
      maxBytes: MAX_FILE_BYTES,
      maxFiles: MAX_FILES,
      inDrive: true,
      access: () => (drive.allowed ? "granted" : "missing"),
      requestAccess: drive.requestAccess,
      list: async (event, signal) => {
        const { calendarId, eventId } = splitEventId(event.id);
        try {
          return filesOf(await this.#event(calendarId, eventId, signal));
        } catch (error) {
          throw accessError(error);
        }
      },
      // They all open in Drive.
      load: (_event, file) =>
        Promise.reject(
          new MailError("provider", `No content for "${file.name}".`, {
            reason: "noContent",
            params: { name: file.name },
          }),
        ),
    };
  }

  readonly access = (): CalendarAccess =>
    this.#session.hasScopes(CALENDAR_SCOPES) ? "granted" : "missing";

  readonly requestAccess = (): Promise<void> =>
    this.#session.requestScopes(CALENDAR_SCOPES);

  readonly subscribe = (listener: () => void): (() => void) =>
    this.#session.subscribe(listener);

  async listCalendars(signal?: AbortSignal): Promise<readonly Calendar[]> {
    this.#checkAccess();
    const entries = await this.#all<GoogleCalendarListEntry>(
      "users/me/calendarList",
      { minAccessRole: "reader" },
      signal,
    );
    return entries
      .map((entry): Calendar => ({
        id: asCalendarId(entry.id),
        name: entry.summaryOverride ?? entry.summary ?? entry.id,
        color: entry.backgroundColor ?? "#039be5",
        primary: entry.primary === true,
        shownByDefault: entry.primary === true || entry.selected === true,
        readOnly: entry.accessRole === "reader",
        ...(entry.conferenceProperties?.allowedConferenceSolutionTypes?.includes(
          "hangoutsMeet",
        )
          ? { videoCall: "googleMeet" as const }
          : {}),
        ...(popups(entry.defaultReminders).length > 0
          ? { defaultReminders: popups(entry.defaultReminders) }
          : {}),
      }))
      .sort((a, b) => Number(b.primary) - Number(a.primary));
  }

  async listEvents(
    calendarIds: readonly CalendarId[],
    range: DateRange,
    signal?: AbortSignal,
  ): Promise<readonly CalendarEvent[]> {
    this.#checkAccess();
    const lists = await Promise.all(
      calendarIds.map(async (calendarId) => {
        let defaults: readonly GoogleReminder[] | undefined;
        const events = await this.#all<GoogleEvent>(
          `calendars/${enc(calendarId)}/events`,
          {
            timeMin: range.from,
            timeMax: range.to,
            singleEvents: true,
            orderBy: "startTime",
            maxResults: 2500,
          },
          signal,
          (page) => {
            defaults ??= page.defaultReminders;
          },
        );
        return events
          .filter((event) => event.status !== "cancelled")
          .map((event) => toCalendarEvent(calendarId, event, defaults));
      }),
    );
    return lists.flat();
  }

  listColors(): Promise<EventColors> {
    return Promise.resolve({ several: false, colors: GOOGLE_COLORS });
  }

  /** Sets your attendee answer (Google sends the organizer an update). */
  async respond(
    event: CalendarEvent,
    answer: Rsvp,
    { signal }: RespondOptions = {},
  ): Promise<CalendarEvent> {
    const { calendarId, eventId } = splitEventId(event.id);
    const path = `calendars/${enc(calendarId)}/events/${enc(eventId)}`;
    try {
      const current = await this.#http.get<GoogleEvent>(
        path,
        undefined,
        signal,
      );
      const attendees = (current.attendees ?? []).map((attendee) =>
        attendee.self ? { ...attendee, responseStatus: answer } : attendee,
      );
      const updated = await this.#http.patch<GoogleEvent>(
        `${path}?sendUpdates=all`,
        { attendees },
        signal,
      );
      return toCalendarEvent(calendarId, updated);
    } catch (error) {
      throw accessError(error);
    }
  }

  async findInvitation(
    uid: string,
    signal?: AbortSignal,
  ): Promise<CalendarEvent | undefined> {
    if (this.access() === "missing") return undefined;
    try {
      const page = await this.#http.get<GooglePage<GoogleEvent>>(
        "calendars/primary/events",
        { iCalUID: uid, maxResults: 5 },
        signal,
      );
      const found = page.items?.find((event) => event.status !== "cancelled");
      return found
        ? toCalendarEvent("primary", found, page.defaultReminders)
        : undefined;
    } catch (error) {
      throw accessError(error);
    }
  }

  async loadForEdit(
    event: CalendarEvent,
    signal?: AbortSignal,
  ): Promise<EditableEvent> {
    const { calendarId, eventId } = splitEventId(event.id);
    try {
      const current = await this.#event(calendarId, eventId, signal);
      const master = current.recurringEventId
        ? await this.#event(calendarId, current.recurringEventId, signal)
        : current;
      const description = current.description?.trim() ?? "";
      const defaults = await this.#defaults(calendarId, current, signal);
      const email = emailReminders(current, defaults).length;
      return {
        draft: {
          calendarId: asCalendarId(calendarId),
          title: current.summary ?? "",
          start: time(current.start),
          end: time(current.end),
          location: current.location ?? "",
          descriptionHtml: description,
          guests: (current.attendees ?? [])
            .filter((attendee) => !attendee.self && !attendee.resource)
            .flatMap((attendee) => person(attendee) ?? []),
          videoCall: hasConference(current),
          repeat: repeatOf(master.recurrence, time(master.start)),
          reminders: remindersOf(current, defaults),
          colorIds: current.colorId ? [current.colorId] : [],
          showAs: showAsOf(current),
          attachments: filesOf(current),
        },
        videoCallFixed: false,
        firstOccurrence:
          current.recurringEventId === undefined ||
          sameTime(current.originalStartTime, master.start),
        ...(email > 0
          ? { maxReminders: Math.max(0, MAX_REMINDERS - email) }
          : {}),
      };
    } catch (error) {
      throw accessError(error);
    }
  }

  async createEvent(
    draft: EventDraft,
    options: WriteOptions,
  ): Promise<EventChange & { readonly event: CalendarEvent }> {
    const calendarId = draft.calendarId;
    const [colorId] = draft.colorIds;
    const files = await this.#addFiles(
      draft.attachments,
      newGuests(draft.guests),
      options,
    );
    const body = {
      id: newEventId(),
      summary: draft.title,
      start: googleTime(draft.start),
      end: googleTime(draft.end),
      ...(draft.location ? { location: draft.location } : {}),
      ...(draft.descriptionHtml ? { description: draft.descriptionHtml } : {}),
      ...(draft.guests.length > 0
        ? { attendees: attendeesFor(draft.guests) }
        : {}),
      ...(draft.repeat && draft.repeat.kind !== "custom"
        ? { recurrence: [ruleOf(draft.repeat, draft.start)] }
        : {}),
      ...(draft.videoCall ? { conferenceData: meetRequest() } : {}),
      reminders: reminderBody(draft.reminders),
      ...(colorId ? { colorId } : {}),
      transparency: transparencyOf(draft.showAs),
      ...(files.attachments.length > 0
        ? { attachments: files.attachments }
        : {}),
    };
    try {
      const created = await files.with(() =>
        this.#insert(calendarId, body, options),
      );
      const event = toCalendarEvent(calendarId, created);
      return {
        event,
        undo: async (undo) => {
          await this.#remove(calendarId, created.id, undo);
          await files.discard();
        },
      };
    } catch (error) {
      throw accessError(error);
    }
  }

  async updateEvent(
    event: CalendarEvent,
    changes: EventChanges,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    const { calendarId, eventId } = splitEventId(event.id);
    const { signal } = options;
    try {
      const current = await this.#event(calendarId, eventId, signal);
      const masterId = current.recurringEventId;
      if (masterId === undefined)
        return await this.#change(calendarId, current, changes, options);
      if (scope === "this") {
        // An occurrence can't repeat on its own.
        const { repeat: _repeat, ...own } = changes;
        return await this.#change(calendarId, current, own, options);
      }
      const master = await this.#event(calendarId, masterId, signal);
      if (
        scope === "all" ||
        sameTime(current.originalStartTime, master.start)
      ) {
        const start = changes.start
          ? moveLike(time(master.start), time(current.start), changes.start)
          : undefined;
        const end = changes.end
          ? moveLike(time(master.end), time(current.end), changes.end)
          : undefined;
        return await this.#change(
          calendarId,
          master,
          {
            ...changes,
            ...(start ? { start } : {}),
            ...(end ? { end } : {}),
          },
          options,
        );
      }
      return await this.#split(calendarId, master, current, changes, options);
    } catch (error) {
      throw accessError(error);
    }
  }

  async deleteEvent(
    event: CalendarEvent,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    const { calendarId, eventId } = splitEventId(event.id);
    const { signal } = options;
    try {
      const current = await this.#event(calendarId, eventId, signal);
      const masterId = current.recurringEventId;
      let target = current;
      if (masterId !== undefined && scope !== "this") {
        const master = await this.#event(calendarId, masterId, signal);
        if (
          scope === "following" &&
          !sameTime(current.originalStartTime, master.start)
        ) {
          // The series ends before this occurrence.
          const before = master.recurrence ?? [];
          const { old } = splitRule(before, time(current.originalStartTime), 0);
          await this.#patch(
            calendarId,
            master.id,
            { recurrence: old },
            options,
          );
          return {
            undo: async (undo) => {
              await this.#patch(
                calendarId,
                master.id,
                { recurrence: before },
                undo,
              );
            },
          };
        }
        target = master;
      }
      await this.#remove(calendarId, target.id, options);
      return {
        undo: async (undo) => {
          // Google keeps deleted events (as cancelled) for a while.
          try {
            await this.#patch(
              calendarId,
              target.id,
              { status: "confirmed" },
              undo,
            );
          } catch (error) {
            if (!isMailError(error, "not-found")) throw error;
            await this.#insert(
              calendarId,
              { ...copyOf(target), id: newEventId() },
              undo,
            );
          }
        },
      };
    } catch (error) {
      throw accessError(error);
    }
  }

  /** Applies changes to one event (an occurrence, a series' master, or a single event). */
  async #change(
    calendarId: string,
    current: GoogleEvent,
    changes: EventChanges,
    options: WriteOptions,
  ): Promise<EventChange> {
    const body: Record<string, unknown> = {};
    if (changes.title !== undefined) body.summary = changes.title;
    if (changes.start !== undefined)
      body.start = wholeTime(googleTime(changes.start));
    if (changes.end !== undefined)
      body.end = wholeTime(googleTime(changes.end));
    if (changes.location !== undefined) body.location = changes.location;
    if (changes.descriptionHtml !== undefined)
      body.description = changes.descriptionHtml;
    if (changes.guests !== undefined)
      body.attendees = attendeesFor(changes.guests, current.attendees);
    if (changes.reminders !== undefined)
      body.reminders = reminderBody(
        changes.reminders,
        emailReminders(
          current,
          await this.#defaults(calendarId, current, options.signal),
        ),
      );
    if (
      changes.videoCall !== undefined &&
      changes.videoCall !== hasConference(current)
    )
      body.conferenceData = changes.videoCall ? meetRequest() : null;
    const isSeries = current.recurrence !== undefined;
    if (changes.repeat !== undefined && changes.repeat?.kind !== "custom") {
      const start = changes.start ?? time(current.start);
      // Left-out dates go along with the start.
      const extra =
        retimeRule(
          (current.recurrence ?? []).filter((line) => !/^RRULE:/i.test(line)),
          time(current.start),
          start,
        ) ?? [];
      body.recurrence = changes.repeat
        ? [ruleOf(changes.repeat, start), ...extra]
        : [];
    } else if (isSeries && changes.start !== undefined) {
      const moved = retimeRule(
        current.recurrence ?? [],
        time(current.start),
        changes.start,
      );
      if (!moved) throw repeatFixedError();
      body.recurrence = moved;
    }
    if (changes.colorIds !== undefined)
      body.colorId = changes.colorIds[0] ?? null;
    if (changes.showAs !== undefined)
      body.transparency = transparencyOf(changes.showAs);
    const files = await this.#changeFiles(current, changes, options);
    if (changes.attachments !== undefined) body.attachments = files.attachments;
    const before = snapshotOf(current);
    const undoBody = Object.fromEntries(
      Object.keys(body).map((key) => [key, before[key]]),
    );
    await files.with(() => this.#patch(calendarId, current.id, body, options));
    return {
      undo: async (undo) => {
        await this.#patch(calendarId, current.id, undoBody, undo);
        await files.discard();
      },
    };
  }

  /** "This and following": the series ends before the occurrence, a new one starts with the changes. */
  async #split(
    calendarId: string,
    master: GoogleEvent,
    occurrence: GoogleEvent,
    changes: EventChanges,
    options: WriteOptions,
  ): Promise<EventChange> {
    const rules = master.recurrence ?? [];
    const at = time(occurrence.originalStartTime);
    const counted = rules.some((line) => /^RRULE:.*COUNT=/i.test(line));
    const before = counted
      ? (
          await this.#all<GoogleEvent>(
            `calendars/${enc(calendarId)}/events/${enc(master.id)}/instances`,
            {
              timeMax: new Date(timeOf(at)).toISOString(),
              showDeleted: true,
              maxResults: 2500,
            },
            options.signal,
          )
        ).length
      : 0;
    const { old, rest } = splitRule(rules, at, before);
    const start = changes.start ?? time(occurrence.start);
    const end = changes.end ?? time(occurrence.end);
    // One that was moved on its own only counts where it was planned once
    // the day changes: the rule names that day.
    const from =
      dayOf(start) === dayOf(time(occurrence.start))
        ? time(occurrence.start)
        : at;
    let recurrence: string[] | undefined;
    if (changes.repeat === undefined || changes.repeat?.kind === "custom") {
      recurrence = retimeRule(rest, from, start);
      if (!recurrence) throw repeatFixedError();
    } else if (changes.repeat)
      recurrence = [
        ruleOf(changes.repeat, start),
        ...(retimeRule(
          rest.filter((line) => !/^RRULE:/i.test(line)),
          from,
          start,
        ) ?? []),
      ];
    const files = await this.#changeFiles(master, changes, options);
    const colorId = changes.colorIds ? changes.colorIds[0] : master.colorId;
    const body = {
      id: newEventId(),
      summary: changes.title ?? master.summary ?? "",
      start: googleTime(start),
      end: googleTime(end),
      location: changes.location ?? master.location ?? "",
      description: changes.descriptionHtml ?? master.description ?? "",
      attendees:
        changes.guests === undefined
          ? (master.attendees ?? [])
          : attendeesFor(changes.guests, master.attendees),
      ...(recurrence ? { recurrence } : {}),
      reminders:
        changes.reminders === undefined
          ? (master.reminders ?? { useDefault: true })
          : reminderBody(
              changes.reminders,
              emailReminders(
                master,
                await this.#defaults(calendarId, master, options.signal),
              ),
            ),
      ...((changes.videoCall ?? hasConference(master))
        ? { conferenceData: master.conferenceData ?? meetRequest() }
        : {}),
      ...(colorId ? { colorId } : {}),
      transparency: changes.showAs
        ? transparencyOf(changes.showAs)
        : (master.transparency ?? "opaque"),
      attachments: files.attachments,
    };
    const created = await files.with(() =>
      splitSeries({
        create: () => this.#insert(calendarId, body, options),
        shorten: async () => {
          await this.#patch(
            calendarId,
            master.id,
            { recurrence: old },
            options,
          );
        },
        remove: ({ id }) =>
          this.#remove(calendarId, id, { notify: options.notify }),
      }),
    );
    return {
      undo: async (undo) => {
        await this.#patch(calendarId, master.id, { recurrence: rules }, undo);
        await this.#remove(calendarId, created.id, undo);
        await files.discard();
      },
    };
  }

  /**
   * An event's files after `changes`: new ones uploaded, and what guests who
   * are new have to read shared with them.
   */
  async #changeFiles(
    current: GoogleEvent,
    changes: EventChanges,
    options: WriteOptions,
  ): Promise<ReadyFiles> {
    const removed = new Set(changes.attachments?.removed);
    const kept = (current.attachments ?? []).filter(
      (attachment) => !removed.has(attachmentId(attachment)),
    );
    const added = newGuests(changes.guests, current);
    const staying =
      changes.guests ??
      (current.attendees ?? [])
        .filter((attendee) => !attendee.self && !attendee.resource)
        .flatMap((attendee) => person(attendee) ?? []);
    return this.#addFiles(
      changes.attachments?.added ?? [],
      staying.map((guest) => guest.address),
      options,
      kept,
      added,
    );
  }

  /**
   * Uploads files for an event before it's written, so the invitation has
   * them and the guests can open them. Files that are there already (`kept`)
   * are shared with the guests who are new.
   */
  async #addFiles(
    files: readonly DraftFile[],
    guests: readonly string[],
    options: WriteOptions,
    kept: readonly GoogleAttachment[] = [],
    added: readonly string[] = [],
  ): Promise<ReadyFiles> {
    const { signal } = options;
    const drive = this.#drive;
    const undo: (() => Promise<void>)[] = [];
    /** Best effort: what's left over is a file in the user's own Drive. */
    const discard = async () => {
      for (const step of undo.splice(0)) await step().catch(() => undefined);
    };
    const problems: FileProblem[] = [];
    const attachments = [...kept];
    const share = async (
      fileId: string,
      name: string,
      url: string,
      readers: readonly string[],
    ) => {
      const shared = await drive.share(fileId, readers, signal);
      const problem = notShared({ name, url }, shared);
      if (problem) problems.push(problem);
      return shared;
    };
    try {
      for (const file of files) {
        const uploaded = await drive.upload(file, signal);
        undo.push(() => drive.trash(uploaded.id));
        const url =
          uploaded.webViewLink ??
          `https://drive.google.com/file/d/${enc(uploaded.id)}/view`;
        const title = uploaded.name ?? file.name;
        attachments.push({
          fileUrl: url,
          fileId: uploaded.id,
          title,
          mimeType: uploaded.mimeType ?? file.mimeType,
        });
        await share(uploaded.id, title, url, guests);
      }
      for (const { fileId, fileUrl, title } of kept) {
        if (fileId === undefined || added.length === 0) continue;
        const { permissions } = await share(
          fileId,
          title ?? "",
          fileUrl ?? "",
          added,
        );
        if (permissions.length > 0)
          undo.push(() => drive.unshare(fileId, permissions));
      }
    } catch (error) {
      await discard();
      throw error;
    }
    return {
      attachments,
      discard,
      with: async (write) => {
        let result;
        try {
          result = await write();
        } catch (error) {
          await discard();
          throw error;
        }
        for (const problem of problems) options.onFileProblem?.(problem);
        return result;
      },
    };
  }

  /** The calendar's default reminders, if `event` uses them. */
  async #defaults(
    calendarId: string,
    event: GoogleEvent,
    signal: AbortSignal | undefined,
  ): Promise<readonly GoogleReminder[] | undefined> {
    if (event.reminders?.useDefault === false) return undefined;
    const entry = await this.#http.get<GoogleCalendarListEntry>(
      `users/me/calendarList/${enc(calendarId)}`,
      undefined,
      signal,
    );
    return entry.defaultReminders;
  }

  #event(
    calendarId: string,
    eventId: string,
    signal: AbortSignal | undefined,
  ): Promise<GoogleEvent> {
    return this.#http.get<GoogleEvent>(
      `calendars/${enc(calendarId)}/events/${enc(eventId)}`,
      undefined,
      signal,
    );
  }

  /** Creates an event with its own id, so a repeated request can't create two. */
  async #insert(
    calendarId: string,
    body: Record<string, unknown> & { readonly id: string },
    options: WriteOptions,
  ): Promise<GoogleEvent> {
    try {
      return await this.#http.post<GoogleEvent>(
        `calendars/${enc(calendarId)}/events?${writeParams(options)}`,
        body,
        options.signal,
      );
    } catch (error) {
      // An earlier attempt created it after all.
      if (isMailError(error) && error.status === 409)
        return this.#event(calendarId, body.id, options.signal);
      throw error;
    }
  }

  #patch(
    calendarId: string,
    eventId: string,
    body: Record<string, unknown>,
    options: WriteOptions,
  ): Promise<GoogleEvent> {
    return this.#http.patch<GoogleEvent>(
      `calendars/${enc(calendarId)}/events/${enc(eventId)}?${writeParams(options)}`,
      body,
      options.signal,
    );
  }

  async #remove(
    calendarId: string,
    eventId: string,
    options: WriteOptions,
  ): Promise<void> {
    await this.#http.delete(
      `calendars/${enc(calendarId)}/events/${enc(eventId)}?${writeParams(options)}`,
      options.signal,
    );
  }

  #checkAccess() {
    if (this.access() === "missing")
      throw new MailError("unavailable", "Calendar access isn't allowed yet.", {
        reason: "calendarAccessNeeded",
      });
  }

  async #all<T>(
    path: string,
    params: Readonly<Record<string, string | number | boolean>>,
    signal: AbortSignal | undefined,
    onPage?: (page: GooglePage<T>) => void,
  ): Promise<T[]> {
    const items: T[] = [];
    let pageToken: string | undefined;
    try {
      do {
        const page = await this.#http.get<GooglePage<T>>(
          path,
          { ...params, ...(pageToken ? { pageToken } : {}) },
          signal,
        );
        onPage?.(page);
        items.push(...(page.items ?? []));
        pageToken = page.nextPageToken;
      } while (pageToken !== undefined);
    } catch (error) {
      throw accessError(error);
    }
    return items;
  }
}
