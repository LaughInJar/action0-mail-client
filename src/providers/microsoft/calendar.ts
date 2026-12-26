import type { ScopedSession } from "../../auth/types";
import { CALENDAR_SCOPES } from "../../auth/microsoft/msal";
import {
  asCalendarId,
  asEventId,
  repeatFixedError,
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
  type EventId,
  type ReminderSync,
  type EventChanges,
  type EventColors,
  type EventDraft,
  type EventTime,
  type FileChanges,
  type RespondOptions,
  type ResponseStatus,
  type Rsvp,
  type SeriesScope,
  type ShowAs,
  type WriteOptions,
} from "../../core/calendar";
import { isMailError, MailError } from "../../core/errors";
import type { EmailAddress } from "../../core/model";
import { dayOf, moveLike, splitSeries } from "../../core/recurrence";
import { localZone, wallTime } from "../../core/timeZones";
import {
  listAttachments,
  SMALL_ATTACHMENT_BYTES,
  uploadAttachment,
  type UploadFile,
} from "./attachmentUpload";
import { colorOfPreset } from "./folders";
import type { GraphHttp } from "./http";
import { toAttachmentInfo } from "./mappers";
import {
  graphRecurrence,
  plannedBefore,
  repeatOfGraph,
  retimeGraph,
  splitGraph,
  type GraphRecurrence,
} from "./recurrence";
import type {
  GraphAttachment,
  GraphCategory,
  GraphPage,
  GraphRecipient,
} from "./types";
import { ianaZone, loadZones, usableZone, windowsZone } from "./zones";

/** An entry of Outlook's reminder list (`reminderView`). */
interface GraphReminder {
  readonly eventId?: string;
  readonly reminderFireTime?: { readonly dateTime?: string };
}

/** The fields of Graph's event resource that action0 reads. */
export interface GraphEvent {
  readonly id: string;
  readonly subject?: string | null;
  readonly start?: { readonly dateTime?: string; readonly timeZone?: string };
  readonly end?: { readonly dateTime?: string; readonly timeZone?: string };
  readonly originalStartTimeZone?: string;
  readonly isAllDay?: boolean;
  readonly isCancelled?: boolean;
  readonly isOrganizer?: boolean;
  readonly showAs?: string;
  readonly type?: string;
  readonly location?: { readonly displayName?: string };
  readonly body?: {
    readonly contentType?: "html" | "text";
    readonly content?: string;
  };
  readonly onlineMeeting?: { readonly joinUrl?: string } | null;
  readonly onlineMeetingUrl?: string | null;
  readonly organizer?: GraphRecipient;
  readonly attendees?: readonly (GraphRecipient & {
    readonly type?: string;
    readonly status?: { readonly response?: string };
  })[];
  readonly responseStatus?: { readonly response?: string };
  readonly iCalUId?: string;
  readonly webLink?: string;
  readonly calendar?: { readonly id?: string };
  readonly seriesMasterId?: string | null;
  readonly isReminderOn?: boolean;
  readonly reminderMinutesBeforeStart?: number;
  readonly isOnlineMeeting?: boolean;
  readonly recurrence?: GraphRecurrence | null;
  /** When an occurrence was planned to start (ISO with offset). */
  readonly originalStart?: string | null;
  /** Names of the user's categories, which give it its colour. */
  readonly categories?: readonly string[];
  readonly hasAttachments?: boolean;
}

interface GraphCalendar {
  readonly id: string;
  readonly name?: string;
  readonly hexColor?: string;
  readonly color?: string;
  readonly isDefaultCalendar?: boolean;
  readonly canEdit?: boolean;
  readonly allowedOnlineMeetingProviders?: readonly string[];
}

/** `$select` of events. */
export const EVENT_SELECT =
  "id,subject,start,end,originalStartTimeZone,isAllDay,isCancelled,isOrganizer,showAs,type,seriesMasterId,location,body,onlineMeeting,onlineMeetingUrl,organizer,attendees,responseStatus,iCalUId,webLink,isReminderOn,reminderMinutesBeforeStart,categories,hasAttachments";

/** `$select` of an event about to be edited. */
const EDIT_SELECT = `${EVENT_SELECT},isOnlineMeeting,recurrence,originalStart`;

/** Times in Graph's answers come in UTC. */
const UTC = 'outlook.timezone="UTC"';

/** Outlook's named calendar colours, for calendars without a hex colour. */
const NAMED_COLORS: Readonly<Record<string, string>> = {
  lightBlue: "#4f8ad9",
  lightGreen: "#5fb25f",
  lightOrange: "#f2994a",
  lightGray: "#8d8d8d",
  lightYellow: "#d4b106",
  lightTeal: "#2bb3a8",
  lightPink: "#e36fa4",
  lightBrown: "#a07850",
  lightRed: "#e05a5a",
};

/** Outlook's `showAs` values (`unknown` counts as busy). */
const SHOW_AS: Readonly<Record<ShowAs, string>> = {
  busy: "busy",
  free: "free",
  tentative: "tentative",
  away: "oof",
  elsewhere: "workingElsewhere",
};

function showAsOf(event: GraphEvent): ShowAs {
  const found = Object.entries(SHOW_AS).find(
    ([, value]) => value === event.showAs,
  );
  return (found?.[0] ?? "busy") as ShowAs;
}

const enc = encodeURIComponent;

const filesPath = (eventId: string) => `me/events/${enc(eventId)}/attachments`;

/** The files among an event's attachments: not the pictures its text shows. */
function filesOf(
  attachments: readonly GraphAttachment[],
  html: string,
  webLink: string | undefined,
): EventAttachment[] {
  return attachments.flatMap((attachment): EventAttachment[] => {
    const info = toAttachmentInfo(attachment);
    if (!info)
      // A link to OneDrive: Graph doesn't say where it leads, Outlook does.
      return [
        {
          id: attachment.id,
          name: attachment.name ?? "",
          mimeType: attachment.contentType ?? "",
          ...(webLink ? { url: webLink } : {}),
          fixed: true,
        },
      ];
    if (info.contentId !== undefined && html.includes(`cid:${info.contentId}`))
      return [];
    return [
      {
        id: info.id,
        name: info.filename,
        mimeType: info.mimeType,
        size: info.size,
      },
    ];
  });
}

function person(
  recipient: GraphRecipient | undefined,
): EmailAddress | undefined {
  const address = recipient?.emailAddress?.address;
  if (!address) return undefined;
  const name = recipient.emailAddress.name?.trim();
  return name && name !== address ? { name, address } : { address };
}

const RESPONSES: Readonly<Record<string, ResponseStatus>> = {
  accepted: "accepted",
  organizer: "accepted",
  tentativelyAccepted: "tentative",
  declined: "declined",
};

function response(value: string | undefined): ResponseStatus {
  return RESPONSES[value ?? ""] ?? "needsAction";
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c] ?? c};`,
  );

/** Graph's UTC times ("2026-10-20T09:30:00.0000000") as ISO instants. */
function utc(value: string | undefined): string {
  if (!value) return new Date(0).toISOString();
  return new Date(
    /[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`,
  ).toISOString();
}

/** A Graph event as a {@link CalendarEvent}. */
export function toCalendarEvent(
  calendarId: string,
  event: GraphEvent,
): CalendarEvent {
  const allDay = event.isAllDay === true;
  const attendees: Attendee[] = (event.attendees ?? []).flatMap((attendee) => {
    const address = person(attendee);
    return address
      ? [
          {
            address,
            response: response(attendee.status?.response),
            ...(attendee.type === "optional" ? { optional: true } : {}),
            ...(attendee.type === "resource" ? { resource: true } : {}),
          },
        ]
      : [];
  });
  const organizer = person(event.organizer);
  const meetingUrl =
    event.onlineMeeting?.joinUrl ?? event.onlineMeetingUrl ?? undefined;
  const content = event.body?.content?.trim();
  const showAs = showAsOf(event);
  const zone = event.originalStartTimeZone
    ? {
        timeZone:
          ianaZone(event.originalStartTimeZone) ?? event.originalStartTimeZone,
      }
    : {};
  return {
    id: asEventId(event.id),
    calendarId: asCalendarId(calendarId),
    title: event.subject ?? "",
    // All-day events are dates; in UTC their midnight keeps the date.
    start: allDay
      ? { date: (event.start?.dateTime ?? "").slice(0, 10) }
      : { dateTime: utc(event.start?.dateTime), ...zone },
    end: allDay
      ? { date: (event.end?.dateTime ?? "").slice(0, 10) }
      : { dateTime: utc(event.end?.dateTime), ...zone },
    ...(event.location?.displayName
      ? { location: event.location.displayName }
      : {}),
    ...(content
      ? {
          description:
            event.body?.contentType === "text"
              ? { text: content }
              : { html: content },
        }
      : {}),
    ...(meetingUrl ? { meetingUrl } : {}),
    ...(organizer ? { organizer } : {}),
    attendees,
    ...(event.isOrganizer === false
      ? { myResponse: response(event.responseStatus?.response) }
      : {}),
    status: event.isCancelled ? "cancelled" : "confirmed",
    recurring:
      event.type === "occurrence" ||
      event.type === "exception" ||
      event.type === "seriesMaster",
    ...(event.seriesMasterId ? { seriesId: event.seriesMasterId } : {}),
    organizedByMe: event.isOrganizer !== false,
    ...(event.categories?.length ? { colorIds: event.categories } : {}),
    ...(showAs !== "busy" ? { showAs } : {}),
    ...(event.hasAttachments ? { hasAttachments: true as const } : {}),
    ...(event.isReminderOn === true
      ? { reminders: [event.reminderMinutesBeforeStart ?? 15] }
      : {}),
    ...(event.iCalUId ? { uid: event.iCalUId } : {}),
    ...(event.webLink ? { webLink: event.webLink } : {}),
  };
}

/** A time as Graph takes it: the clock time in a zone, named the Windows way. */
function graphTime(value: EventTime): {
  dateTime: string;
  timeZone: string;
} {
  if ("date" in value)
    return {
      dateTime: `${value.date}T00:00:00`,
      timeZone: windowsZone(localZone()),
    };
  const zone = usableZone(value.timeZone);
  const { date, time } = wallTime(Date.parse(value.dateTime), zone);
  return { dateTime: `${date}T${time}`, timeZone: windowsZone(zone) };
}

/** Graph attendees for guests, keeping how those already invited are listed. */
function attendeesFor(
  guests: readonly EmailAddress[],
  current: GraphEvent["attendees"] = [],
): unknown[] {
  const known = new Map(
    current.map((attendee) => [
      attendee.emailAddress?.address?.toLowerCase(),
      attendee,
    ]),
  );
  const rooms = current.filter((attendee) => attendee.type === "resource");
  return [
    ...rooms.map(({ emailAddress, type }) => ({ emailAddress, type })),
    ...guests.map((guest) => {
      const existing = known.get(guest.address.toLowerCase());
      return existing && existing.type !== "resource"
        ? { emailAddress: existing.emailAddress, type: existing.type }
        : {
            emailAddress: {
              address: guest.address,
              ...(guest.name ? { name: guest.name } : {}),
            },
            type: "required",
          };
    }),
  ];
}

/**
 * Splits a Teams meeting's description into your text and Outlook's join
 * text, which starts at its separator line (a row of underscores).
 */
export function splitMeetingText(html: string): {
  readonly own: string;
  readonly meeting: string;
} {
  const inner = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const line = inner.search(/_{30,}/);
  if (line === -1) return { own: inner, meeting: "" };
  const cut = inner.lastIndexOf("<div", line);
  const at = cut === -1 ? line : cut;
  return { own: inner.slice(0, at).trim(), meeting: inner.slice(at) };
}

/** The day an occurrence was planned on, where its series is planned. */
function plannedDay(event: GraphEvent): string {
  const zone = usableZone(
    event.recurrence?.range?.recurrenceTimeZone ??
      event.originalStartTimeZone ??
      undefined,
  );
  const at = event.originalStart ?? event.start?.dateTime;
  return at ? wallTime(Date.parse(utcInstant(at)), zone).date : "";
}

/** Graph's UTC times, with or without an offset, as an ISO instant. */
function utcInstant(value: string): string {
  return /[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`;
}

/** What a copy of `event` (a new event like it) is created with. */
function copyOf(
  event: GraphEvent,
  mapped: CalendarEvent,
): Record<string, unknown> & { readonly attendees: readonly unknown[] } {
  return {
    subject: event.subject ?? "",
    start: graphTime(mapped.start),
    end: graphTime(mapped.end),
    isAllDay: event.isAllDay === true,
    ...(event.location?.displayName ? { location: event.location } : {}),
    ...(event.body?.content ? { body: event.body } : {}),
    attendees: (event.attendees ?? []).map(({ emailAddress, type }) => ({
      emailAddress,
      type,
    })),
    ...(event.recurrence ? { recurrence: event.recurrence } : {}),
    isReminderOn: event.isReminderOn === true,
    reminderMinutesBeforeStart: event.reminderMinutesBeforeStart ?? 15,
    categories: event.categories ?? [],
    showAs: SHOW_AS[showAsOf(event)],
  };
}

/** The event has files, or pictures in its text, that a copy needs too. */
const hasFiles = (event: GraphEvent) =>
  event.hasAttachments === true || /cid:/i.test(event.body?.content ?? "");

/** New files of the editor, ready to upload. */
function uploads(files: readonly DraftFile[]): UploadFile[] {
  return files.flatMap(({ name, mimeType, content }) =>
    content
      ? [
          {
            filename: name,
            mimeType: mimeType || "application/octet-stream",
            content,
          },
        ]
      : [],
  );
}

/** Outlook's reminder fields for these reminders (it keeps the first). */
function reminderFields(minutes: readonly number[]): {
  isReminderOn: boolean;
  reminderMinutesBeforeStart: number;
} {
  const [first] = minutes;
  return {
    isReminderOn: first !== undefined,
    reminderMinutesBeforeStart: first ?? 15,
  };
}

const ANSWER_ACTIONS: Readonly<Record<Rsvp, string>> = {
  accepted: "accept",
  tentative: "tentativelyAccept",
  declined: "decline",
};

/**
 * {@link CalendarProvider} for a Microsoft account (Graph). Calendar access
 * (`Calendars.ReadWrite`) has its own consent: without it, requests reject
 * as `unavailable` and {@link access} turns `missing`, while mail works on.
 */
export class GraphCalendarProvider implements CalendarProvider {
  readonly canRespond = true;
  readonly canEdit = true;
  readonly guestNotices = "always";
  /** Outlook keeps one reminder per event. */
  readonly maxReminders = 1;
  readonly showAsOptions: readonly ShowAs[] = [
    "busy",
    "free",
    "tentative",
    "away",
    "elsewhere",
  ];
  readonly attachments: EventAttachments;
  readonly #http: GraphHttp;
  readonly #mail: GraphHttp;
  readonly #session: ScopedSession & { readonly loginHint: string };

  /**
   * @param http Client whose token carries {@link CALENDAR_SCOPES}.
   * @param session The account's session, for consent to calendar access.
   * @param options `personal`: an Outlook.com account, whose limit for
   *   attachments is lower; `mail`: client with the mail's token, whose
   *   permissions include the category list (default: `http`).
   */
  constructor(
    http: GraphHttp,
    session: ScopedSession & { readonly loginHint: string },
    options: { readonly personal?: boolean; readonly mail?: GraphHttp } = {},
  ) {
    this.#http = http;
    this.#mail = options.mail ?? http;
    this.#session = session;
    this.attachments = {
      maxBytes: (options.personal ? 20 : 25) * 1024 * 1024,
      list: async (event, signal) =>
        filesOf(
          await listAttachments(http, filesPath(event.id), signal),
          event.description?.html ?? "",
          event.webLink,
        ),
      load: (event, file, signal) =>
        http.getBlob(`${filesPath(event.id)}/${enc(file.id)}/$value`, signal),
    };
  }

  readonly access = (): CalendarAccess =>
    this.#session.hasScopes(CALENDAR_SCOPES) ? "granted" : "missing";

  /** Outlook's reminders: what's snoozed or dismissed anywhere shows here too. */
  readonly reminderSync: ReminderSync = {
    list: async (range, signal) => {
      const reminders: { eventId: EventId; fireAt: string }[] = [];
      let next: URL | undefined = this.#http.url(
        `me/reminderView(startDateTime='${range.from.slice(0, 19)}',endDateTime='${range.to.slice(0, 19)}')`,
      );
      while (next) {
        const page: GraphPage<GraphReminder> = await this.#http.get<
          GraphPage<GraphReminder>
        >(next, undefined, signal, UTC);
        for (const reminder of page.value ?? [])
          if (reminder.eventId && reminder.reminderFireTime?.dateTime)
            reminders.push({
              eventId: asEventId(reminder.eventId),
              fireAt: utc(reminder.reminderFireTime.dateTime),
            });
        const link = page["@odata.nextLink"];
        next = link ? new URL(link) : undefined;
      }
      return reminders;
    },
    dismiss: async (eventId) => {
      await this.#http.post(
        `me/events/${enc(eventId)}/dismissReminder`,
        undefined,
      );
    },
    snooze: async (eventId, until) => {
      await this.#http.post(`me/events/${enc(eventId)}/snoozeReminder`, {
        newReminderTime: {
          dateTime: new Date(until).toISOString().slice(0, 19),
          timeZone: "UTC",
        },
      });
    },
  };

  readonly requestAccess = (): Promise<void> =>
    this.#session.requestScopes(CALENDAR_SCOPES);

  readonly subscribe = (listener: () => void): (() => void) =>
    this.#session.subscribe(listener);

  async listCalendars(signal?: AbortSignal): Promise<readonly Calendar[]> {
    const page = await this.#http.get<GraphPage<GraphCalendar>>(
      "me/calendars",
      {
        $select:
          "id,name,hexColor,color,isDefaultCalendar,canEdit,allowedOnlineMeetingProviders",
        $top: 100,
      },
      signal,
    );
    return (page.value ?? [])
      .map((calendar): Calendar => ({
        id: asCalendarId(calendar.id),
        name: calendar.name ?? "",
        color:
          calendar.hexColor || NAMED_COLORS[calendar.color ?? ""] || "#4f8ad9",
        primary: calendar.isDefaultCalendar === true,
        shownByDefault: true,
        readOnly: calendar.canEdit === false,
        ...(calendar.allowedOnlineMeetingProviders?.includes("teamsForBusiness")
          ? { videoCall: "teams" as const }
          : {}),
        // Outlook's default for new events.
        defaultReminders: [15],
      }))
      .sort((a, b) => Number(b.primary) - Number(a.primary));
  }

  async listEvents(
    calendarIds: readonly CalendarId[],
    range: DateRange,
    signal?: AbortSignal,
  ): Promise<readonly CalendarEvent[]> {
    await loadZones();
    const lists = await Promise.all(
      calendarIds.map(async (calendarId) => {
        const events: CalendarEvent[] = [];
        let next: URL | undefined = this.#http.url(
          `me/calendars/${enc(calendarId)}/calendarView`,
          {
            startDateTime: range.from,
            endDateTime: range.to,
            $select: EVENT_SELECT,
            $top: 250,
          },
        );
        while (next) {
          const page: GraphPage<GraphEvent> = await this.#http.get<
            GraphPage<GraphEvent>
          >(next, undefined, signal, 'outlook.timezone="UTC"');
          for (const event of page.value ?? [])
            if (!event.isCancelled)
              events.push(toCalendarEvent(calendarId, event));
          const link = page["@odata.nextLink"];
          next = link ? new URL(link) : undefined;
        }
        return events;
      }),
    );
    return lists.flat();
  }

  /** The account's Outlook categories; an event can have several. */
  async listColors(signal?: AbortSignal): Promise<EventColors> {
    const page = await this.#mail.get<GraphPage<GraphCategory>>(
      "me/outlook/masterCategories",
      undefined,
      signal,
    );
    return {
      several: true,
      colors: (page.value ?? []).map(({ displayName, color }) => {
        const css = colorOfPreset(color)?.background;
        return {
          id: displayName,
          name: displayName,
          ...(css ? { color: css } : {}),
        };
      }),
    };
  }

  /** Accepts, tentatively accepts or declines; the organizer gets your answer. */
  async respond(
    event: CalendarEvent,
    answer: Rsvp,
    { signal }: RespondOptions = {},
  ): Promise<CalendarEvent> {
    await this.#http.post(
      `me/events/${enc(event.id)}/${ANSWER_ACTIONS[answer]}`,
      { sendResponse: true },
      signal ? { signal } : {},
    );
    const me = this.#session.loginHint.toLowerCase();
    return {
      ...event,
      myResponse: answer,
      attendees: event.attendees.map((attendee) =>
        attendee.address.address.toLowerCase() === me
          ? { ...attendee, response: answer }
          : attendee,
      ),
    };
  }

  async findInvitation(
    uid: string,
    signal?: AbortSignal,
  ): Promise<CalendarEvent | undefined> {
    await loadZones();
    if (this.access() === "missing") return undefined;
    const page = await this.#http.get<GraphPage<GraphEvent>>(
      "me/events",
      {
        $filter: `iCalUId eq '${uid.replace(/'/g, "''")}'`,
        $select: EVENT_SELECT,
        $expand: "calendar($select=id)",
        $top: 1,
      },
      signal,
      'outlook.timezone="UTC"',
    );
    const found = page.value?.[0];
    return found ? toCalendarEvent(found.calendar?.id ?? "", found) : undefined;
  }

  async loadForEdit(
    event: CalendarEvent,
    signal?: AbortSignal,
  ): Promise<EditableEvent> {
    await loadZones();
    const current = await this.#event(event.id, signal);
    const master = current.seriesMasterId
      ? await this.#event(current.seriesMasterId, signal)
      : current;
    const mapped = toCalendarEvent(event.calendarId, current);
    const content = current.body?.content ?? "";
    const { own, meeting } = splitMeetingText(content);
    const description =
      current.body?.contentType === "text"
        ? content
            .split(/\n{2,}/)
            .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
            .join("")
        : // Outlook's join text of a Teams meeting stays out of the editor.
          current.isOnlineMeeting
          ? own
          : own + meeting;
    const me = this.#session.loginHint.toLowerCase();
    const attachments = current.hasAttachments
      ? await listAttachments(this.#http, filesPath(current.id), signal)
      : [];
    return {
      draft: {
        calendarId: event.calendarId,
        title: current.subject ?? "",
        start: mapped.start,
        end: mapped.end,
        location: current.location?.displayName ?? "",
        descriptionHtml: content.trim() ? description : "",
        guests: (current.attendees ?? [])
          .filter((attendee) => attendee.type !== "resource")
          .flatMap((attendee) => person(attendee) ?? [])
          .filter((address) => address.address.toLowerCase() !== me),
        videoCall: current.isOnlineMeeting === true,
        reminders: mapped.reminders ?? [],
        repeat: repeatOfGraph(
          master.recurrence,
          dayOf(toCalendarEvent(event.calendarId, master).start),
        ),
        colorIds: current.categories ?? [],
        showAs: showAsOf(current),
        attachments: filesOf(attachments, content, current.webLink),
      },
      videoCallFixed: current.isOnlineMeeting === true,
      firstOccurrence:
        !current.seriesMasterId ||
        plannedDay(current) === master.recurrence?.range?.startDate,
    };
  }

  async createEvent(
    draft: EventDraft,
    options: WriteOptions,
  ): Promise<EventChange & { readonly event: CalendarEvent }> {
    await loadZones();
    const zone =
      "date" in draft.start ? localZone() : usableZone(draft.start.timeZone);
    const body = {
      // Graph ignores a repeated request with the same transaction.
      transactionId: crypto.randomUUID(),
      subject: draft.title,
      start: graphTime(draft.start),
      end: graphTime(draft.end),
      isAllDay: "date" in draft.start,
      ...(draft.location ? { location: { displayName: draft.location } } : {}),
      ...(draft.descriptionHtml
        ? { body: { contentType: "html", content: draft.descriptionHtml } }
        : {}),
      attendees: attendeesFor(draft.guests),
      ...(draft.repeat && draft.repeat.kind !== "custom"
        ? {
            recurrence: graphRecurrence(
              draft.repeat,
              dayOf(draft.start),
              windowsZone(zone),
            ),
          }
        : {}),
      ...(draft.videoCall
        ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" }
        : {}),
      ...reminderFields(draft.reminders),
      categories: draft.colorIds,
      showAs: SHOW_AS[draft.showAs],
    };
    const created = await this.#create(
      draft.calendarId,
      body,
      options,
      uploads(draft.attachments),
    );
    return {
      event: toCalendarEvent(draft.calendarId, created),
      undo: (undo) =>
        this.#http.delete(`me/events/${enc(created.id)}`, undo.signal),
    };
  }

  async updateEvent(
    event: CalendarEvent,
    changes: EventChanges,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    await loadZones();
    const current = await this.#event(event.id, options.signal);
    const masterId = current.seriesMasterId;
    if (!masterId)
      return this.#change(event.calendarId, current, changes, options);
    if (scope === "this") {
      // An occurrence can't repeat on its own.
      const { repeat: _repeat, ...own } = changes;
      return this.#change(event.calendarId, current, own, options);
    }
    const master = await this.#event(masterId, options.signal);
    if (
      scope === "all" ||
      plannedDay(current) === master.recurrence?.range?.startDate
    ) {
      const series = toCalendarEvent(event.calendarId, master);
      const own = toCalendarEvent(event.calendarId, current);
      return this.#change(
        event.calendarId,
        master,
        {
          ...changes,
          ...(changes.start
            ? { start: moveLike(series.start, own.start, changes.start) }
            : {}),
          ...(changes.end
            ? { end: moveLike(series.end, own.end, changes.end) }
            : {}),
        },
        options,
      );
    }
    return this.#split(event, master, current, changes, options);
  }

  async deleteEvent(
    event: CalendarEvent,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    await loadZones();
    const current = await this.#event(event.id, options.signal);
    const masterId = current.seriesMasterId;
    let target = current;
    if (masterId && scope !== "this") {
      const master = await this.#event(masterId, options.signal);
      const day = plannedDay(current);
      if (
        scope === "following" &&
        day !== master.recurrence?.range?.startDate
      ) {
        const before = master.recurrence ?? {};
        const { old } = splitGraph(before, day, 0);
        await this.#patch(master.id, { recurrence: old }, options);
        return {
          undo: async (undo) => {
            await this.#patch(master.id, { recurrence: before }, undo);
          },
        };
      }
      target = master;
    }
    // Deleting a meeting can't be undone, everything else can: with its files.
    const { files } =
      hasFiles(target) && !target.attendees?.length
        ? await this.#download(target.id, [], options.signal)
        : { files: [] };
    await this.#http.delete(`me/events/${enc(target.id)}`, options.signal);
    // Graph can't bring deleted events back: undo creates a copy (an
    // occurrence comes back as an event of its own).
    const copy = {
      ...copyOf(target, toCalendarEvent(event.calendarId, target)),
      ...(target === current ? { recurrence: null } : {}),
      transactionId: crypto.randomUUID(),
    };
    return {
      undo: async (undo) => {
        await this.#create(event.calendarId, copy, undo, files);
      },
    };
  }

  /** Changes one event: an occurrence, a series' master or a single event. */
  async #change(
    calendarId: CalendarId,
    current: GraphEvent,
    changes: EventChanges,
    options: WriteOptions,
  ): Promise<EventChange> {
    const mapped = toCalendarEvent(calendarId, current);
    const body: Record<string, unknown> = {};
    const undo: Record<string, unknown> = {};
    const set = (key: string, value: unknown, before: unknown) => {
      body[key] = value;
      undo[key] = before;
    };
    if (changes.title !== undefined)
      set("subject", changes.title, current.subject ?? "");
    const start = changes.start ?? mapped.start;
    if (changes.start !== undefined) {
      set("start", graphTime(changes.start), graphTime(mapped.start));
      set("isAllDay", "date" in changes.start, current.isAllDay === true);
    }
    if (changes.end !== undefined)
      set("end", graphTime(changes.end), graphTime(mapped.end));
    if (changes.location !== undefined)
      set(
        "location",
        { displayName: changes.location },
        current.location ?? { displayName: "" },
      );
    if (changes.descriptionHtml !== undefined) {
      const meeting = current.isOnlineMeeting
        ? splitMeetingText(current.body?.content ?? "").meeting
        : "";
      set(
        "body",
        { contentType: "html", content: changes.descriptionHtml + meeting },
        current.body ?? { contentType: "html", content: "" },
      );
    }
    if (changes.guests !== undefined)
      set(
        "attendees",
        attendeesFor(changes.guests, current.attendees),
        attendeesFor(
          (current.attendees ?? []).flatMap((attendee) =>
            attendee.type === "resource" ? [] : (person(attendee) ?? []),
          ),
          current.attendees,
        ),
      );
    if (changes.reminders !== undefined) {
      const before = reminderFields(mapped.reminders ?? []);
      for (const [key, value] of Object.entries(
        reminderFields(changes.reminders),
      ))
        set(key, value, before[key as keyof typeof before]);
    }
    // Teams meetings can't be taken off again.
    if (changes.videoCall === true && current.isOnlineMeeting !== true) {
      body.isOnlineMeeting = true;
      body.onlineMeetingProvider = "teamsForBusiness";
    }
    const zone = windowsZone(
      "date" in start ? localZone() : usableZone(start.timeZone),
    );
    if (changes.repeat !== undefined && changes.repeat?.kind !== "custom")
      set(
        "recurrence",
        changes.repeat
          ? graphRecurrence(changes.repeat, dayOf(start), zone)
          : null,
        current.recurrence ?? null,
      );
    else if (current.recurrence && changes.start !== undefined) {
      const from = dayOf(mapped.start);
      const to = dayOf(changes.start);
      if (from !== to) {
        const moved = retimeGraph(current.recurrence, from, to);
        if (!moved) throw repeatFixedError();
        set("recurrence", moved, current.recurrence);
      }
    }
    if (changes.colorIds !== undefined)
      set("categories", changes.colorIds, current.categories ?? []);
    if (changes.showAs !== undefined)
      set("showAs", SHOW_AS[changes.showAs], SHOW_AS[showAsOf(current)]);
    // Files alone don't make Outlook tell the guests: the text, written
    // again as it is, does.
    if (
      changes.attachments &&
      Object.keys(body).length === 0 &&
      current.attendees?.length &&
      current.body
    )
      set("body", current.body, current.body);
    // Before the update goes out, so the guests get it with the files.
    const undoFiles = changes.attachments
      ? await this.#changeFiles(current.id, changes.attachments, options.signal)
      : undefined;
    try {
      await this.#patch(current.id, body, options);
    } catch (error) {
      await undoFiles?.().catch(() => undefined);
      throw error;
    }
    return {
      undo: async (options) => {
        await undoFiles?.(options.signal);
        await this.#patch(current.id, undo, options);
      },
    };
  }

  /** "This and following": the series ends before the occurrence, a new one starts with the changes. */
  async #split(
    event: CalendarEvent,
    master: GraphEvent,
    occurrence: GraphEvent,
    changes: EventChanges,
    options: WriteOptions,
  ): Promise<EventChange> {
    const recurrence = master.recurrence ?? {};
    const day = plannedDay(occurrence);
    const before =
      recurrence.range?.type === "numbered"
        ? plannedBefore(recurrence, day)
        : 0;
    const { old, rest } = splitGraph(recurrence, day, before);
    const mapped = toCalendarEvent(event.calendarId, occurrence);
    const start = changes.start ?? mapped.start;
    const end = changes.end ?? mapped.end;
    const zone = windowsZone(
      "date" in start ? localZone() : usableZone(start.timeZone),
    );
    const meeting = master.isOnlineMeeting
      ? splitMeetingText(master.body?.content ?? "").meeting
      : "";
    let next: GraphRecurrence | null;
    if (changes.repeat === undefined || changes.repeat?.kind === "custom") {
      // From the planned day; one changed on its own keeps the pattern where
      // it can't move ("the second Tuesday").
      const moved =
        retimeGraph(rest, day, dayOf(start)) ??
        retimeGraph(rest, dayOf(mapped.start), dayOf(start));
      if (!moved) throw repeatFixedError();
      next = moved;
    } else
      next = changes.repeat
        ? graphRecurrence(changes.repeat, dayOf(start), zone)
        : null;
    const body = {
      transactionId: crypto.randomUUID(),
      subject: changes.title ?? master.subject ?? "",
      start: graphTime(start),
      end: graphTime(end),
      isAllDay: "date" in start,
      location: {
        displayName: changes.location ?? master.location?.displayName ?? "",
      },
      body:
        changes.descriptionHtml === undefined
          ? (master.body ?? { contentType: "html", content: "" })
          : { contentType: "html", content: changes.descriptionHtml + meeting },
      attendees:
        changes.guests === undefined
          ? (master.attendees ?? []).map(({ emailAddress, type }) => ({
              emailAddress,
              type,
            }))
          : attendeesFor(changes.guests, master.attendees),
      ...(next ? { recurrence: next } : {}),
      ...(changes.reminders === undefined
        ? {
            isReminderOn: master.isReminderOn === true,
            reminderMinutesBeforeStart: master.reminderMinutesBeforeStart ?? 15,
          }
        : reminderFields(changes.reminders)),
      ...((changes.videoCall ?? master.isOnlineMeeting)
        ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" }
        : {}),
      categories: changes.colorIds ?? master.categories ?? [],
      showAs: SHOW_AS[changes.showAs ?? showAsOf(master)],
    };
    // The new series gets copies of the files.
    const { files, links } = hasFiles(master)
      ? await this.#download(
          master.id,
          changes.attachments?.removed ?? [],
          options.signal,
        )
      : { files: [], links: [] };
    const created = await splitSeries({
      create: () =>
        this.#create(event.calendarId, body, options, [
          ...files,
          ...uploads(changes.attachments?.added ?? []),
        ]),
      shorten: async () => {
        await this.#patch(master.id, { recurrence: old }, options);
      },
      remove: ({ id }) => this.#http.delete(`me/events/${enc(id)}`),
    });
    if (links.length > 0)
      options.onFileProblem?.({ kind: "notCopied", names: links });
    return {
      undo: async (undo) => {
        await this.#patch(master.id, { recurrence }, undo);
        await this.#http.delete(`me/events/${enc(created.id)}`, undo.signal);
      },
    };
  }

  #event(id: string, signal: AbortSignal | undefined): Promise<GraphEvent> {
    return this.#http.get<GraphEvent>(
      `me/events/${enc(id)}`,
      { $select: EDIT_SELECT },
      signal,
      UTC,
    );
  }

  /**
   * Creates an event. Outlook invites the guests right away, so one with
   * files gets them first, and its guests afterwards; if that fails, it
   * goes away again and nobody has heard of it.
   */
  async #create(
    calendarId: CalendarId,
    body: Record<string, unknown> & { readonly attendees: readonly unknown[] },
    options: WriteOptions,
    files: readonly UploadFile[] = [],
  ): Promise<GraphEvent> {
    const { signal } = options;
    const { attendees } = body;
    const created = await this.#http.post<GraphEvent>(
      `me/calendars/${enc(calendarId)}/events`,
      files.length > 0 ? { ...body, attendees: [] } : body,
      { ...(signal ? { signal } : {}), prefer: UTC },
    );
    if (files.length === 0) return created;
    try {
      await this.#attach(created.id, files, signal);
      const invited =
        attendees.length > 0
          ? await this.#patch(created.id, { attendees }, options)
          : undefined;
      return { ...(invited ?? created), hasAttachments: true };
    } catch (error) {
      await this.#http
        .delete(`me/events/${enc(created.id)}`)
        .catch(() => undefined);
      throw error;
    }
  }

  /**
   * Adds and removes files of an event; resolves to what takes that back.
   * Graph can't restore a file, so removed ones stay in memory for it.
   */
  async #changeFiles(
    eventId: string,
    { added, removed }: FileChanges,
    signal: AbortSignal | undefined,
  ): Promise<(signal?: AbortSignal) => Promise<void>> {
    const gone: UploadFile[] = [];
    const ids: string[] = [];
    const undo = async (signal?: AbortSignal) => {
      await this.#detach(eventId, ids.splice(0), signal);
      if (gone.length > 0) await this.#attach(eventId, gone.splice(0), signal);
    };
    const path = filesPath(eventId);
    const leaving =
      removed.length > 0
        ? (await listAttachments(this.#http, path, signal)).filter(({ id }) =>
            removed.includes(id),
          )
        : [];
    const kept = await Promise.all(
      leaving.map((attachment) => this.#bytesOf(eventId, attachment, signal)),
    );
    ids.push(...(await this.#attach(eventId, uploads(added), signal)));
    try {
      for (const [index, { id }] of leaving.entries()) {
        await this.#detach(eventId, [id], signal);
        const file = kept[index];
        if (file) gone.push(file);
      }
    } catch (error) {
      await undo().catch(() => undefined);
      throw error;
    }
    return undo;
  }

  /** Uploads files to an event (all, or none if one fails); resolves to their ids. */
  async #attach(
    eventId: string,
    files: readonly UploadFile[],
    signal: AbortSignal | undefined,
  ): Promise<string[]> {
    const path = filesPath(eventId);
    // Upload sessions don't say the new file's id: it's the one that wasn't there.
    const before = files.some(
      ({ content }) => content.size > SMALL_ATTACHMENT_BYTES,
    )
      ? await listAttachments(this.#http, path, signal)
      : [];
    const ids: string[] = [];
    const unnamed: string[] = [];
    const findUnnamed = async (signal?: AbortSignal) => {
      if (unnamed.length === 0) return;
      const known = new Set([...before.map(({ id }) => id), ...ids]);
      for (const { id, name } of await listAttachments(
        this.#http,
        path,
        signal,
      )) {
        const at = unnamed.indexOf(name ?? "");
        if (known.has(id) || at === -1) continue;
        unnamed.splice(at, 1);
        ids.push(id);
      }
    };
    try {
      for (const file of files) {
        const id = await uploadAttachment(this.#http, path, file, signal);
        if (id === undefined) unnamed.push(file.filename);
        else ids.push(id);
      }
      await findUnnamed(signal);
    } catch (error) {
      try {
        await findUnnamed();
        await this.#detach(eventId, ids, undefined);
      } catch {
        // The first error says more.
      }
      throw error;
    }
    return ids;
  }

  /** Takes files off an event (those that are gone already count as well). */
  async #detach(
    eventId: string,
    ids: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<void> {
    for (const id of ids)
      try {
        await this.#http.delete(`${filesPath(eventId)}/${enc(id)}`, signal);
      } catch (error) {
        if (!isMailError(error, "not-found")) throw error;
      }
  }

  /** An event's files with their bytes, for a copy of it; links can't be copied. */
  async #download(
    eventId: string,
    without: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<{
    readonly files: readonly UploadFile[];
    readonly links: readonly string[];
  }> {
    const attachments = (
      await listAttachments(this.#http, filesPath(eventId), signal)
    ).filter(({ id }) => !without.includes(id));
    const files = await Promise.all(
      attachments.map((attachment) =>
        this.#bytesOf(eventId, attachment, signal),
      ),
    );
    return {
      files: files.filter((file) => file !== undefined),
      links: attachments.flatMap(({ name }, index) =>
        files[index] ? [] : [name ?? ""],
      ),
    };
  }

  /** A file with its bytes; undefined for a link to OneDrive. */
  async #bytesOf(
    eventId: string,
    attachment: GraphAttachment,
    signal: AbortSignal | undefined,
  ): Promise<UploadFile | undefined> {
    const info = toAttachmentInfo(attachment);
    if (!info) return undefined;
    const { filename, mimeType, contentId } = info;
    return {
      filename,
      mimeType,
      content: await this.#http.getBlob(
        `${filesPath(eventId)}/${enc(attachment.id)}/$value`,
        signal,
      ),
      ...(contentId === undefined ? {} : { contentId }),
    };
  }

  async #patch(
    id: string,
    body: Record<string, unknown>,
    options: WriteOptions,
  ): Promise<GraphEvent | undefined> {
    if (Object.keys(body).length === 0) return undefined;
    try {
      return await this.#http.patch<GraphEvent>(
        `me/events/${enc(id)}`,
        body,
        options.signal,
        UTC,
      );
    } catch (error) {
      if (isMailError(error, "not-found"))
        throw new MailError("not-found", "The event no longer exists.", {
          cause: error,
          reason: "eventGone",
        });
      throw error;
    }
  }
}
