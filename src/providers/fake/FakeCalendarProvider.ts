import {
  asEventId,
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
  type ReminderSync,
  type Repeat,
  type RespondOptions,
  type ResponseStatus,
  type Rsvp,
  type SeriesScope,
  type ShowAs,
  type WriteOptions,
} from "../../core/calendar";
import { MailError } from "../../core/errors";
import { GOOGLE_COLORS } from "../../core/eventColors";
import type { EmailAddress } from "../../core/model";
import {
  dayAfter,
  daysBetween,
  moveLike,
  previousDay,
} from "../../core/recurrence";
import { Emitter } from "../../lib/emitter";
import { sleep } from "../../lib/sleep";

/** One kind of event of the fake calendar, placed relative to "now". */
export interface FakeEventTemplate {
  readonly key: string;
  readonly calendarId: CalendarId;
  readonly title: string;
  /** Repeats on these weekdays (1 = Monday … 7 = Sunday). */
  readonly weekdays?: readonly number[];
  /** Otherwise once: days after the Monday of the week of "now". */
  readonly day?: number;
  /** "HH:MM" local; absent for all-day events. */
  readonly start?: string;
  readonly end?: string;
  /** All-day events: how many days (default 1). */
  readonly days?: number;
  readonly location?: string;
  readonly description?: string;
  readonly meetingUrl?: string;
  readonly organizer?: EmailAddress;
  readonly attendees?: readonly EmailAddress[];
  /** You're invited: your starting answer. */
  readonly invited?: ResponseStatus;
  readonly uid?: string;
  /** Reminders, minutes before the start. */
  readonly reminders?: readonly number[];
  readonly colorIds?: readonly string[];
  readonly showAs?: ShowAs;
  readonly attachments?: readonly DraftFile[];
}

/** In-memory content of a fake calendar source. */
export interface FakeCalendarData {
  readonly calendars: readonly Calendar[];
  readonly events: readonly FakeEventTemplate[];
  readonly me: EmailAddress;
  /** "Now", to place the events around. */
  readonly now: number;
  /** The events' colours: Google's (the default), or categories like Outlook's. */
  readonly colors?: EventColors;
  /** What events can show as (default: busy and free). */
  readonly showAsOptions?: readonly ShowAs[];
}

/** A write the fake provider took, for tests. */
export interface FakeCalendarWrite {
  readonly kind: "create" | "update" | "delete" | "undo" | "dismiss" | "snooze";
  readonly scope?: SeriesScope;
  readonly notify: boolean;
}

/** The fields an occurrence can change on its own. */
interface FakeFields {
  readonly title: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly location?: string;
  readonly description?: { readonly html?: string; readonly text?: string };
  readonly guests: readonly EmailAddress[];
  readonly videoCall: boolean;
  readonly reminders: readonly number[];
  readonly colorIds: readonly string[];
  readonly showAs: ShowAs;
  readonly files: readonly DraftFile[];
}

/** An event or series as the fake calendar stores it. */
interface FakeRecord extends FakeFields {
  /** The series id; occurrences are `<id>@<day>`. */
  readonly id: string;
  readonly calendarId: CalendarId;
  readonly meetingUrl?: string;
  readonly organizer?: EmailAddress;
  /** You're invited: your starting answer. */
  readonly invited?: ResponseStatus;
  readonly uid: string;
  /** How it repeats; `custom` series repeat on {@link weekdays}. */
  readonly repeat: Repeat | null;
  /** Weekdays (1 = Monday … 7 = Sunday) of a `custom` series. */
  readonly weekdays?: readonly number[];
  /** Last day of a `custom` series. */
  readonly until?: string;
  /** Occurrences changed on their own (or deleted: `null`), by their planned day. */
  readonly exceptions: Readonly<Record<string, Partial<FakeFields> | null>>;
}

const DAY = 24 * 60 * 60 * 1000;
const pad = (n: number) => String(n).padStart(2, "0");

/** A local date as "YYYY-MM-DD". */
export function localDate(time: Date): string {
  return `${String(time.getFullYear())}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}

function parseLocal(day: string): Date {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function mondayOf(time: number): Date {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  const weekday = (day.getDay() + 6) % 7; // Monday = 0
  day.setDate(day.getDate() - weekday);
  return day;
}

function at(day: Date, hhmm: string): Date {
  const [hours = 0, minutes = 0] = hhmm.split(":").map(Number);
  const time = new Date(day);
  time.setHours(hours, minutes, 0, 0);
  return time;
}

/** Epoch ms of an event time (all-day dates at local midnight). */
function timeOf(value: EventTime): number {
  return "date" in value
    ? parseLocal(value.date).getTime()
    : Date.parse(value.dateTime);
}

/** The local day an event time starts on. */
function dayOfTime(value: EventTime): string {
  return "date" in value ? value.date : localDate(new Date(value.dateTime));
}

/** An event time moved to another local day, keeping its clock time. */
function onOtherDay(value: EventTime, from: string, to: string): EventTime {
  const shift = parseLocal(to).getTime() - parseLocal(from).getTime();
  if ("date" in value) {
    const day = new Date(timeOf(value));
    day.setDate(day.getDate() + Math.round(shift / DAY));
    return { date: localDate(day) };
  }
  const time = new Date(value.dateTime);
  time.setDate(time.getDate() + Math.round(shift / DAY));
  return { ...value, dateTime: time.toISOString() };
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c] ?? c};`,
  );

/**
 * {@link CalendarProvider} kept in memory: the templates become series
 * placed around "now", and everything can be answered, created, changed and
 * deleted (an occurrence, the series from one on, or all of it), with undo.
 * Used by the demo account and tests.
 */
export class FakeCalendarProvider implements CalendarProvider {
  readonly canRespond = true;
  readonly canEdit = true;
  readonly guestNotices: "ask" | "always";
  readonly maxReminders: number;
  readonly showAsOptions: readonly ShowAs[];
  readonly attachments: EventAttachments;
  readonly reminderSync?: ReminderSync;
  /** Dismissed or snoozed reminders (Outlook-like), by event id. */
  readonly #reminderState = new Map<
    string,
    { readonly dismissed?: true; readonly snoozedUntil?: number }
  >();
  readonly #data: FakeCalendarData;
  readonly #latencyMs: number;
  readonly #responses = new Map<string, Rsvp>();
  readonly #records = new Map<string, FakeRecord>();
  readonly #emitter = new Emitter();
  #access: CalendarAccess;
  #driveAccess: CalendarAccess = "missing";
  #created = 0;
  /** Set to make answers and changes fail (to exercise rollback). */
  failWrites = false;
  /** Set to make mails to guests and organizers fail while changes go through. */
  failMails = false;
  /** Guests files can't be shared with (with `filesInDrive`). */
  unshareable: readonly string[] = [];
  /** Every write, oldest first (for tests). */
  readonly writes: FakeCalendarWrite[] = [];

  constructor(
    data: FakeCalendarData,
    options: {
      latencyMs?: number;
      access?: CalendarAccess;
      guestNotices?: "ask" | "always";
      /** Keeps reminders itself like Outlook (one per event, synced snoozes). */
      syncedReminders?: boolean;
      /** Files go to a drive like Google's, which has to be allowed first. */
      filesInDrive?: boolean;
    } = {},
  ) {
    this.#data = data;
    this.showAsOptions = data.showAsOptions ?? ["busy", "free"];
    this.attachments = {
      maxBytes: 25 * 1024 * 1024,
      ...(options.filesInDrive
        ? {
            inDrive: true as const,
            access: () => this.#driveAccess,
            requestAccess: () => {
              this.#driveAccess = "granted";
              this.#emitter.emit();
              return Promise.resolve();
            },
          }
        : {}),
      list: async (event, signal) => {
        await this.#ready(signal);
        return this.#files(event).map(withoutContent);
      },
      load: async (event, file, signal) => {
        await this.#ready(signal);
        const content = this.#files(event).find(
          ({ id }) => id === file.id,
        )?.content;
        if (!content)
          throw new MailError("not-found", `No content for "${file.name}".`, {
            reason: "noContent",
            params: { name: file.name },
          });
        return content;
      },
    };
    this.#latencyMs = options.latencyMs ?? 0;
    this.#access = options.access ?? "granted";
    this.guestNotices = options.guestNotices ?? "ask";
    this.maxReminders = options.syncedReminders ? 1 : 5;
    if (options.syncedReminders)
      this.reminderSync = {
        list: async (range, signal) => {
          const events = await this.listEvents(
            this.#data.calendars.map((calendar) => calendar.id),
            range,
            signal,
          );
          return events.flatMap((event) => {
            const [minutes] = event.reminders ?? [];
            const state = this.#reminderState.get(event.id);
            if (minutes === undefined || state?.dismissed) return [];
            const fireAt =
              state?.snoozedUntil ?? timeOf(event.start) - minutes * 60_000;
            return [
              { eventId: event.id, fireAt: new Date(fireAt).toISOString() },
            ];
          });
        },
        dismiss: async (eventId) => {
          await this.#ready(undefined);
          this.#checkWrites();
          this.#reminderState.set(eventId, { dismissed: true });
          this.writes.push({ kind: "dismiss", notify: false });
        },
        snooze: async (eventId, until) => {
          await this.#ready(undefined);
          this.#checkWrites();
          this.#reminderState.set(eventId, { snoozedUntil: Date.parse(until) });
          this.writes.push({ kind: "snooze", notify: false });
        },
      };
    for (const template of data.events) {
      const record = this.#fromTemplate(template);
      this.#records.set(record.id, record);
    }
  }

  readonly access = (): CalendarAccess => this.#access;

  readonly requestAccess = (): Promise<void> => {
    this.#access = "granted";
    this.#emitter.emit();
    return Promise.resolve();
  };

  readonly subscribe = (listener: () => void): (() => void) =>
    this.#emitter.subscribe(listener);

  async listCalendars(signal?: AbortSignal): Promise<readonly Calendar[]> {
    await this.#ready(signal);
    return this.#data.calendars;
  }

  async listColors(signal?: AbortSignal): Promise<EventColors> {
    await this.#ready(signal);
    return this.#data.colors ?? { several: false, colors: GOOGLE_COLORS };
  }

  #files(event: CalendarEvent): readonly DraftFile[] {
    const { record, day } = this.#find(event);
    return this.#fields(record, day)?.files ?? [];
  }

  async listEvents(
    calendarIds: readonly CalendarId[],
    { from, to }: DateRange,
    signal?: AbortSignal,
  ): Promise<readonly CalendarEvent[]> {
    await this.#ready(signal);
    const start = Date.parse(from);
    const end = Date.parse(to);
    const events: CalendarEvent[] = [];
    // Start a month early: events that began (or were planned) before the
    // range can still reach into it.
    for (
      let day = mondayOf(start - 31 * DAY);
      day.getTime() < end;
      day = new Date(day.getTime() + DAY + 2 * 60 * 60 * 1000)
    ) {
      day.setHours(0, 0, 0, 0);
      const key = localDate(day);
      for (const record of this.#records.values()) {
        if (!calendarIds.includes(record.calendarId)) continue;
        if (!occursOn(record, key)) continue;
        const event = this.#occurrence(record, key);
        if (!event) continue;
        if (timeOf(event.start) < end && timeOf(event.end) > start)
          events.push(event);
      }
    }
    return events;
  }

  async respond(
    event: CalendarEvent,
    response: Rsvp,
    options: RespondOptions = {},
  ): Promise<CalendarEvent> {
    await this.#ready(options.signal);
    this.#checkWrites();
    this.#responses.set(event.id, response);
    this.#mail(options);
    return this.#withResponse(event, response);
  }

  async findInvitation(
    uid: string,
    signal?: AbortSignal,
  ): Promise<CalendarEvent | undefined> {
    await this.#ready(signal);
    const record = [...this.#records.values()].find((r) => r.uid === uid);
    return record
      ? this.#occurrence(record, dayOfTime(record.start))
      : undefined;
  }

  async loadForEdit(
    event: CalendarEvent,
    signal?: AbortSignal,
  ): Promise<EditableEvent> {
    await this.#ready(signal);
    const { record, day } = this.#find(event);
    const repeat = record.repeat;
    return {
      draft: {
        calendarId: record.calendarId,
        title: event.title,
        start: event.start,
        end: event.end,
        location: event.location ?? "",
        descriptionHtml:
          event.description?.html ??
          (event.description?.text
            ? `<p>${escapeHtml(event.description.text)}</p>`
            : ""),
        guests: event.attendees
          .filter((a) => !this.#isMe(a.address))
          .map((a) => a.address),
        videoCall: this.#fields(record, day)?.videoCall ?? false,
        repeat: repeat?.kind === "custom" || !repeat ? repeat : { ...repeat },
        reminders: event.reminders ?? [],
        colorIds: event.colorIds ?? [],
        showAs: event.showAs ?? "busy",
        attachments: this.#files(event).map(withoutContent),
      },
      videoCallFixed: false,
      firstOccurrence: day === dayOfTime(record.start),
    };
  }

  async createEvent(
    draft: EventDraft,
    options: WriteOptions,
  ): Promise<EventChange & { readonly event: CalendarEvent }> {
    await this.#ready(options.signal);
    this.#checkWrites();
    this.#created += 1;
    const id = `new-${String(this.#created)}`;
    const record: FakeRecord = {
      id,
      calendarId: draft.calendarId,
      uid: `${id}@demo.example`,
      exceptions: {},
      ...fieldsOf(
        { ...draft, attachments: { added: draft.attachments, removed: [] } },
        [],
      ),
      repeat: draft.repeat?.kind === "custom" ? null : draft.repeat,
      ...(draft.videoCall ? { meetingUrl: `https://meet.example/${id}` } : {}),
    };
    this.#records.set(id, record);
    this.writes.push({ kind: "create", notify: options.notify });
    if (options.notify) this.#mail(options);
    this.#share(draft.attachments, draft.guests, options);
    this.#emitter.emit();
    const event = this.#occurrence(record, dayOfTime(record.start));
    if (!event) throw new Error("A new event has its first occurrence.");
    return { event, undo: this.#undoFor(new Map([[id, undefined]])) };
  }

  async updateEvent(
    event: CalendarEvent,
    changes: EventChanges,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    await this.#ready(options.signal);
    this.#checkWrites();
    const { record, day } = this.#find(event);
    const before = new Map<string, FakeRecord | undefined>([
      [record.id, record],
    ]);
    const files =
      (scope === "all" ? record : this.#fields(record, day))?.files ?? [];
    const fields = fieldsOf(changes, files);
    const repeating = record.repeat !== null;
    const first = day === dayOfTime(record.start);

    if (repeating && scope === "this") {
      this.#records.set(record.id, {
        ...record,
        exceptions: {
          ...record.exceptions,
          [day]: { ...record.exceptions[day], ...fields },
        },
      });
    } else if (!repeating || scope === "all" || first) {
      // Times move the whole series by as much as this occurrence moved.
      const moved = {
        ...(changes.start
          ? { start: moveLike(record.start, event.start, changes.start) }
          : {}),
        ...(changes.end
          ? { end: moveLike(record.end, event.end, changes.end) }
          : {}),
        ...(changes.start
          ? movedDays(
              record,
              daysBetween(dayOfTime(event.start), dayOfTime(changes.start)),
            )
          : {}),
      };
      this.#records.set(record.id, {
        ...record,
        ...fields,
        ...(repeating ? moved : {}),
        ...(changes.repeat !== undefined
          ? repeatFields(changes.repeat, record)
          : {}),
        ...(changes.videoCall === true && !record.meetingUrl
          ? { meetingUrl: `https://meet.example/${record.id}` }
          : {}),
      });
    } else {
      // This and following: the series ends the day before, a new one starts.
      this.#records.set(record.id, endedBefore(record, day));
      this.#created += 1;
      const id = `${record.id}-${String(this.#created)}`;
      const own = this.#fields(record, day);
      const rest: FakeRecord = {
        ...record,
        ...(own ?? {}),
        start: onOtherDay(record.start, dayOfTime(record.start), day),
        end: onOtherDay(record.end, dayOfTime(record.start), day),
        ...(changes.start
          ? movedDays(record, daysBetween(day, dayOfTime(changes.start)))
          : {}),
        ...fields,
        id,
        uid: `${id}@demo.example`,
        exceptions: {},
        ...(changes.repeat !== undefined
          ? repeatFields(changes.repeat, record)
          : {}),
      };
      this.#records.set(id, rest);
      before.set(id, undefined);
    }
    this.writes.push({ kind: "update", scope, notify: options.notify });
    if (options.notify) this.#mail(options);
    this.#share(
      changes.attachments?.added ?? [],
      changes.guests ?? event.attendees.map(({ address }) => address),
      options,
    );
    this.#emitter.emit();
    return { undo: this.#undoFor(before) };
  }

  async deleteEvent(
    event: CalendarEvent,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange> {
    await this.#ready(options.signal);
    this.#checkWrites();
    const { record, day } = this.#find(event);
    const before = new Map<string, FakeRecord | undefined>([
      [record.id, record],
    ]);
    const first = day === dayOfTime(record.start);
    if (
      record.repeat === null ||
      scope === "all" ||
      (scope === "following" && first)
    )
      this.#records.delete(record.id);
    else if (scope === "this")
      this.#records.set(record.id, {
        ...record,
        exceptions: { ...record.exceptions, [day]: null },
      });
    else this.#records.set(record.id, endedBefore(record, day));
    this.writes.push({ kind: "delete", scope, notify: options.notify });
    this.#emitter.emit();
    return { undo: this.#undoFor(before) };
  }

  /** Puts records back as they were (`undefined`: it didn't exist). */
  #undoFor(
    before: ReadonlyMap<string, FakeRecord | undefined>,
  ): (options: WriteOptions) => Promise<void> {
    return async (options) => {
      await this.#ready(options.signal);
      this.#checkWrites();
      for (const [id, record] of before)
        if (record) this.#records.set(id, record);
        else this.#records.delete(id);
      this.writes.push({ kind: "undo", notify: options.notify });
      this.#emitter.emit();
    };
  }

  #find(event: CalendarEvent): { record: FakeRecord; day: string } {
    const at = event.id.lastIndexOf("@");
    const record = this.#records.get(event.seriesId ?? event.id.slice(0, at));
    if (!record)
      throw new MailError("not-found", "The event no longer exists.", {
        reason: "eventGone",
      });
    return { record, day: event.id.slice(at + 1) };
  }

  async #ready(signal: AbortSignal | undefined) {
    if (this.#latencyMs > 0) await sleep(this.#latencyMs, signal);
    if (this.#access === "missing")
      throw new MailError("unavailable", "Calendar access isn't allowed.", {
        reason: "calendarAccessNeeded",
      });
  }

  /** "Sends" mails about a change: nothing to see, unless they fail. */
  #mail({ onUnsent }: Pick<WriteOptions, "onUnsent">) {
    const send = () =>
      this.failMails
        ? Promise.reject(
            new MailError("provider", "The demo server refused the mail.", {
              reason: "demoRefused",
            }),
          )
        : Promise.resolve();
    send().catch((error: unknown) => onUnsent?.({ error, resend: send }));
  }

  /** "Shares" new files with the guests, as far as {@link unshareable} allows. */
  #share(
    files: readonly DraftFile[],
    guests: readonly EmailAddress[],
    { onFileProblem }: WriteOptions,
  ) {
    const refused = guests
      .map(({ address }) => address)
      .filter((address) => this.unshareable.includes(address));
    if (refused.length === 0) return;
    for (const { name } of files)
      onFileProblem?.({
        kind: "notShared",
        name,
        url: "https://drive.example/file",
        guests: refused,
      });
  }

  #checkWrites() {
    if (this.failWrites)
      throw new MailError("provider", "The demo server refused the change.", {
        reason: "demoRefused",
      });
  }

  #isMe(address: EmailAddress): boolean {
    return (
      address.address.toLowerCase() === this.#data.me.address.toLowerCase()
    );
  }

  #fromTemplate(template: FakeEventTemplate): FakeRecord {
    const monday = mondayOf(this.#data.now);
    const first = new Date(monday);
    if (template.weekdays) {
      // The series started a year ago, on its first weekday.
      const firstWeekday = Math.min(...template.weekdays);
      first.setDate(monday.getDate() - 52 * 7 + firstWeekday - 1);
    } else first.setDate(monday.getDate() + (template.day ?? 0));
    const timed = template.start !== undefined && template.end !== undefined;
    const lastDay = new Date(first);
    lastDay.setDate(first.getDate() + (template.days ?? 1));
    const weekdays = template.weekdays;
    const workdays = weekdays?.join() === "1,2,3,4,5";
    const single = weekdays?.length === 1;
    return {
      id: template.key,
      calendarId: template.calendarId,
      title: template.title,
      start: timed
        ? { dateTime: at(first, template.start ?? "").toISOString() }
        : { date: localDate(first) },
      end: timed
        ? { dateTime: at(first, template.end ?? "").toISOString() }
        : { date: localDate(lastDay) },
      ...(template.location ? { location: template.location } : {}),
      ...(template.description
        ? { description: { text: template.description } }
        : {}),
      ...(template.meetingUrl ? { meetingUrl: template.meetingUrl } : {}),
      ...(template.organizer ? { organizer: template.organizer } : {}),
      guests: template.attendees ?? [],
      videoCall: template.meetingUrl !== undefined,
      reminders: template.reminders ?? [],
      colorIds: template.colorIds ?? [],
      showAs: template.showAs ?? "busy",
      files: template.attachments ?? [],
      ...(template.invited ? { invited: template.invited } : {}),
      uid: template.uid ?? `${template.key}@demo.example`,
      repeat: !weekdays
        ? null
        : workdays
          ? { kind: "weekdays" }
          : single
            ? { kind: "weekly" }
            : { kind: "custom" },
      ...(weekdays && !workdays && !single ? { weekdays } : {}),
      exceptions: {},
    };
  }

  /** The fields of an occurrence: the series' with its own changes; `undefined` if deleted. */
  #fields(record: FakeRecord, day: string): FakeFields | undefined {
    const own = record.exceptions[day];
    if (own === null) return undefined;
    const first = dayOfTime(record.start);
    return {
      ...record,
      start: onOtherDay(record.start, first, day),
      end: onOtherDay(record.end, first, day),
      ...own,
    };
  }

  #occurrence(record: FakeRecord, day: string): CalendarEvent | undefined {
    const fields = this.#fields(record, day);
    if (!fields) return undefined;
    const id = asEventId(`${record.id}@${day}`);
    const invited = record.invited;
    const organizer = record.organizer;
    const mine = organizer === undefined || this.#isMe(organizer);
    const event: CalendarEvent = {
      id,
      calendarId: record.calendarId,
      title: fields.title,
      start: fields.start,
      end: fields.end,
      ...(fields.location ? { location: fields.location } : {}),
      ...(fields.description ? { description: fields.description } : {}),
      ...(record.meetingUrl && fields.videoCall
        ? { meetingUrl: record.meetingUrl }
        : {}),
      ...(organizer ? { organizer } : {}),
      attendees: [
        ...(organizer
          ? [{ address: organizer, response: "accepted" as const }]
          : []),
        ...fields.guests
          .filter((address) => address.address !== organizer?.address)
          .map((address): Attendee => ({
            address,
            response: mine ? "needsAction" : "accepted",
          })),
        ...(invited ? [{ address: this.#data.me, response: invited }] : []),
      ],
      ...(invited ? { myResponse: invited } : {}),
      status: "confirmed",
      recurring: record.repeat !== null,
      ...(record.repeat !== null ? { seriesId: record.id } : {}),
      organizedByMe: mine,
      ...(fields.reminders.length > 0 ? { reminders: fields.reminders } : {}),
      ...(fields.colorIds.length > 0 ? { colorIds: fields.colorIds } : {}),
      ...(fields.showAs !== "busy" ? { showAs: fields.showAs } : {}),
      ...(fields.files.length > 0 ? { hasAttachments: true as const } : {}),
      uid: record.uid,
    };
    const answer = this.#responses.get(id);
    return answer ? this.#withResponse(event, answer) : event;
  }

  #withResponse(event: CalendarEvent, response: Rsvp): CalendarEvent {
    return {
      ...event,
      myResponse: response,
      attendees: event.attendees.map((attendee) =>
        this.#isMe(attendee.address) ? { ...attendee, response } : attendee,
      ),
    };
  }
}

const withoutContent = ({ content: _, ...file }: DraftFile): EventAttachment =>
  file;

/** The stored fields of a draft or of changes to an event with these `files`. */
function fieldsOf(
  changes: Required<EventChanges>,
  files: readonly DraftFile[],
): FakeFields;
function fieldsOf(
  changes: EventChanges,
  files: readonly DraftFile[],
): Partial<FakeFields>;
function fieldsOf(
  changes: EventChanges,
  files: readonly DraftFile[],
): Partial<FakeFields> {
  return {
    ...(changes.title !== undefined ? { title: changes.title } : {}),
    ...(changes.start !== undefined ? { start: changes.start } : {}),
    ...(changes.end !== undefined ? { end: changes.end } : {}),
    ...(changes.location !== undefined ? { location: changes.location } : {}),
    ...(changes.descriptionHtml !== undefined
      ? {
          description: changes.descriptionHtml
            ? { html: changes.descriptionHtml }
            : {},
        }
      : {}),
    ...(changes.guests !== undefined ? { guests: changes.guests } : {}),
    ...(changes.videoCall !== undefined
      ? { videoCall: changes.videoCall }
      : {}),
    ...(changes.reminders !== undefined
      ? { reminders: changes.reminders }
      : {}),
    ...(changes.colorIds !== undefined ? { colorIds: changes.colorIds } : {}),
    ...(changes.showAs !== undefined ? { showAs: changes.showAs } : {}),
    ...(changes.attachments !== undefined
      ? {
          files: [
            ...files.filter(
              ({ id }) => !changes.attachments?.removed.includes(id),
            ),
            ...changes.attachments.added,
          ],
        }
      : {}),
  };
}

/** A new rule for a series; a `custom` one stays as it was. */
function repeatFields(
  repeat: Repeat | null,
  record: FakeRecord,
): Pick<FakeRecord, "repeat" | "weekdays" | "until"> {
  if (repeat?.kind === "custom")
    return {
      repeat: record.repeat,
      ...(record.weekdays ? { weekdays: record.weekdays } : {}),
      ...(record.until ? { until: record.until } : {}),
    };
  return { repeat };
}

/** A series' weekdays and changed occurrences after it moved by `days`. */
function movedDays(
  record: FakeRecord,
  days: number,
): Partial<Pick<FakeRecord, "repeat" | "weekdays" | "until" | "exceptions">> {
  if (days === 0 || !record.repeat) return {};
  const exceptions = Object.fromEntries(
    Object.entries(record.exceptions).map(([day, own]) => [
      dayAfter(day, days),
      own,
    ]),
  );
  const { repeat } = record;
  const named =
    repeat.kind === "weekdays"
      ? [1, 2, 3, 4, 5]
      : repeat.kind === "custom"
        ? record.weekdays
        : undefined;
  if (!named) return { exceptions };
  const weekdays = named.map((day) => ((((day - 1 + days) % 7) + 7) % 7) + 1);
  const until = repeat.kind === "custom" ? record.until : repeat.until;
  const workdays = weekdays.length === 5 && weekdays.every((day) => day <= 5);
  return workdays
    ? { repeat: { kind: "weekdays", ...(until ? { until } : {}) }, exceptions }
    : {
        repeat: { kind: "custom" },
        weekdays,
        ...(until ? { until } : {}),
        exceptions,
      };
}

/** A series that ends the day before `day`. */
function endedBefore(record: FakeRecord, day: string): FakeRecord {
  const until = previousDay(day);
  if (record.repeat?.kind === "custom") return { ...record, until };
  return record.repeat
    ? { ...record, repeat: { ...record.repeat, until } }
    : record;
}

/** Whether a series has an occurrence planned on a local day. */
function occursOn(record: FakeRecord, day: string): boolean {
  const first = dayOfTime(record.start);
  if (day < first) return false;
  const repeat = record.repeat;
  if (repeat === null) return day === first;
  const until = repeat.kind === "custom" ? record.until : repeat.until;
  if (until !== undefined && day > until) return false;
  const date = parseLocal(day);
  const start = parseLocal(first);
  const weekday = ((date.getDay() + 6) % 7) + 1; // 1 = Monday
  switch (repeat.kind) {
    case "daily":
      return true;
    case "weekdays":
      return weekday <= 5;
    case "weekly":
      return date.getDay() === start.getDay();
    case "monthly":
      return date.getDate() === start.getDate();
    case "yearly":
      return (
        date.getDate() === start.getDate() &&
        date.getMonth() === start.getMonth()
      );
    case "custom":
      return (record.weekdays ?? []).includes(weekday);
  }
}
