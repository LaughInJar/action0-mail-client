/**
 * Provider-agnostic calendar model: calendars of an account (or an iCal
 * subscription), and their events as occurrences in a date range, with
 * repeating events already expanded by the provider.
 *
 * All values are plain, JSON-serializable data so the cache layer can
 * persist them unchanged.
 */
import { MailError } from "./errors";
import type { PaletteKey } from "./eventColors";
import type { Brand } from "./ids";
import type { EmailAddress } from "./model";

/** Identifies a calendar within its source. Opaque. */
export type CalendarId = Brand<string, "CalendarId">;

/** Identifies one occurrence of an event within its source. Opaque. */
export type EventId = Brand<string, "EventId">;

/** Brands a raw string as a {@link CalendarId}. */
export const asCalendarId = (value: string): CalendarId => value as CalendarId;
/** Brands a raw string as an {@link EventId}. */
export const asEventId = (value: string): EventId => value as EventId;

/** An answer to an invitation. */
export type Rsvp = "accepted" | "tentative" | "declined";

/** Where an invitee stands: an answer, or none yet. */
export type ResponseStatus = Rsvp | "needsAction";

/** A calendar, as listed in the calendar column. */
export interface Calendar {
  readonly id: CalendarId;
  readonly name: string;
  /** CSS colour, e.g. `#039be5`. */
  readonly color: string;
  /** The account's own calendar. */
  readonly primary: boolean;
  /** Ticked until the user decides (e.g. what Google Calendar shows). */
  readonly shownByDefault: boolean;
  /** Its events can't be changed (holidays, subscriptions, shared read-only). */
  readonly readOnly: boolean;
  /** The video call new events here can get, if any. */
  readonly videoCall?: VideoCall;
  /** Reminders new timed events here start with (minutes before). */
  readonly defaultReminders?: readonly number[];
}

/** A video call a provider adds to an event: Google Meet or a Teams meeting. */
export type VideoCall = "googleMeet" | "teams";

/**
 * When an event starts or ends: an instant for timed events (ISO 8601 with
 * offset, plus the zone it was planned in), or a local date for all-day
 * events, whose end is exclusive (a one-day event ends the next day).
 */
export type EventTime =
  | { readonly dateTime: string; readonly timeZone?: string }
  | { readonly date: string };

/**
 * How an event's time shows to others: `busy` or `free` everywhere;
 * Outlook also knows `tentative`, `away` (out of office) and `elsewhere`
 * (working elsewhere).
 */
export type ShowAs = "busy" | "free" | "tentative" | "away" | "elsewhere";

/** A colour an event can have: one of a palette, or a category (Outlook). */
export interface EventColor {
  /** Opaque; what {@link CalendarEvent.colorIds} names. */
  readonly id: string;
  /** A category's name; palette colours have a `key` instead. */
  readonly name?: string;
  /** Which palette colour it is (its name is the UI's). */
  readonly key?: PaletteKey;
  /** CSS colour (categories may have none). */
  readonly color?: string;
}

/** The colours a source's events can have. */
export interface EventColors {
  /** An event can have several (categories); the first coloured one shows. */
  readonly several: boolean;
  readonly colors: readonly EventColor[];
}

/** A file attached to an event. */
export interface EventAttachment {
  /** Opaque. */
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  /** Bytes, if known. */
  readonly size?: number;
  /** It opens in the browser (a file in Drive, a link) rather than being loaded. */
  readonly url?: string;
  /** It can't be taken off, since undo couldn't put it back (links to OneDrive). */
  readonly fixed?: true;
}

/** An attachment in the editor: one the event has, or a new file (`content`). */
export interface DraftFile extends EventAttachment {
  readonly content?: Blob;
}

/** Someone invited to an event. */
export interface Attendee {
  readonly address: EmailAddress;
  readonly response: ResponseStatus;
  readonly optional?: boolean;
  /** A room or resource rather than a person. */
  readonly resource?: boolean;
}

/** One occurrence of an event. */
export interface CalendarEvent {
  readonly id: EventId;
  readonly calendarId: CalendarId;
  readonly title: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly location?: string;
  /** Raw and **unsanitized**. */
  readonly description?: { readonly html?: string; readonly text?: string };
  /** Link to join an online meeting (Meet, Teams, Zoom). */
  readonly meetingUrl?: string;
  readonly organizer?: EmailAddress;
  readonly attendees: readonly Attendee[];
  /** Your answer, when you're invited (absent for your own events). */
  readonly myResponse?: ResponseStatus;
  readonly status: "confirmed" | "tentative" | "cancelled";
  /** Part of a series. */
  readonly recurring: boolean;
  /** The series an occurrence belongs to (opaque), to change them together. */
  readonly seriesId?: string;
  /** You organize it, or nobody does: it's yours to change (where its calendar allows). */
  readonly organizedByMe: boolean;
  /** Its reminders: minutes before it starts (on-screen ones; none if absent). */
  readonly reminders?: readonly number[];
  /** Its colour or categories, as {@link CalendarProvider.listColors} lists them. */
  readonly colorIds?: readonly string[];
  /**
   * The CSS colour of `colorIds`, where the event says it (Google, calendar
   * servers); otherwise the first coloured one counts.
   */
  readonly color?: string;
  /** How its time shows to others (`busy` if absent). */
  readonly showAs?: ShowAs;
  /**
   * It has files: {@link EventAttachments.list} says which (they never go
   * into the event, which is cached in the browser).
   */
  readonly hasAttachments?: true;
  /** The iCalendar UID, which links invitation mails to the event. */
  readonly uid?: string;
  /** The event in the provider's own calendar app. */
  readonly webLink?: string;
  /**
   * `false`: an invitation that isn't in a calendar yet (read from its
   * mail); answering it puts it into the default calendar.
   */
  readonly inCalendar?: false;
}

/** An iCal subscription, as kept in the settings of this browser. */
export interface IcsSubscription {
  readonly id: string;
  /** `https://…` or `webcal://…` (read as https). Often secret. */
  readonly url: string;
  readonly name: string;
  /** CSS colour. */
  readonly color: string;
}

/** A date range: `from` inclusive, `to` exclusive, both ISO 8601 instants. */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

/**
 * Whether a source's calendars can be read: `missing` means the account
 * hasn't allowed calendar access yet ({@link CalendarProvider.requestAccess}).
 */
export type CalendarAccess = "granted" | "missing";

/**
 * How an event repeats: the rules action0 creates (weekly on the start's
 * weekday, monthly on its day of the month, yearly on its date), ending
 * never or after `until` (a "YYYY-MM-DD" day, inclusive). Any other rule is
 * `custom`: it can't be shown in detail and stays as it is.
 */
export type Repeat =
  | {
      readonly kind: "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
      readonly until?: string;
    }
  | { readonly kind: "custom" };

/**
 * An event as the editor has it: a new one, or every field of an existing
 * one. Timed events' `start` and `end` carry the zone they're planned in.
 */
export interface EventDraft {
  readonly calendarId: CalendarId;
  readonly title: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly location: string;
  /** The description as HTML (empty for none). */
  readonly descriptionHtml: string;
  /** Who's invited, apart from you. */
  readonly guests: readonly EmailAddress[];
  /** It has a video call (of its calendar's {@link Calendar.videoCall} kind). */
  readonly videoCall: boolean;
  /** `null`: it doesn't repeat. */
  readonly repeat: Repeat | null;
  /** Minutes before it starts (at most the provider's `maxReminders`). */
  readonly reminders: readonly number[];
  /** Its colour (at most one) or categories; none for the calendar's colour. */
  readonly colorIds: readonly string[];
  readonly showAs: ShowAs;
  /** Every file it should have: those it keeps, and new ones with content. */
  readonly attachments: readonly DraftFile[];
}

/**
 * Files that are added to an event, and those (ids) taken off it: what was
 * attached elsewhere meanwhile stays.
 */
export interface FileChanges {
  readonly added: readonly DraftFile[];
  readonly removed: readonly string[];
}

/** The fields of an event that change; the calendar can't. */
export type EventChanges = Partial<
  Omit<EventDraft, "calendarId" | "attachments">
> & { readonly attachments?: FileChanges };

/** Which occurrences of a repeating event a change is for. */
export type SeriesScope = "this" | "following" | "all";

/** How a change is made. */
export interface WriteOptions {
  /**
   * Tell the guests (invitations, updates, cancellations). Ignored by
   * providers whose {@link CalendarProvider.guestNotices} is `always`.
   */
  readonly notify: boolean;
  readonly signal?: AbortSignal;
  /**
   * Called when the change went through, but mails about it didn't
   * (providers that send them themselves: calendar servers that don't
   * schedule). The change isn't rejected then.
   */
  readonly onUnsent?: (unsent: UnsentMail) => void;
  /**
   * Called when the change went through, but some guests may not be able to
   * open a file (Drive refused to share it with them without a mail of its
   * own), or a file couldn't go along (links to OneDrive, when a series is
   * split).
   */
  readonly onFileProblem?: (problem: FileProblem) => void;
}

/** What didn't work out with an event's files, while the event was saved. */
export type FileProblem =
  | {
      readonly kind: "notShared";
      readonly name: string;
      /** Where it can be shared by hand. */
      readonly url: string;
      /** Addresses of the guests who can't open it. */
      readonly guests: readonly string[];
    }
  | { readonly kind: "notCopied"; readonly names: readonly string[] };

/** Mails about a change that couldn't be sent, while the change was saved. */
export interface UnsentMail {
  readonly error: unknown;
  /** Sends what's still missing; rejects if that fails again. */
  readonly resend: () => Promise<void>;
}

/** How an answer is given. */
export type RespondOptions = Pick<WriteOptions, "signal" | "onUnsent">;

/** An existing event, read fresh for the editor. */
export interface EditableEvent {
  /** The occurrence's fields, with its series' rule. */
  readonly draft: EventDraft;
  /** Its video call can't be taken off again (Teams). */
  readonly videoCallFixed: boolean;
  /** The first occurrence of its series ("this and following" is everything). */
  readonly firstOccurrence: boolean;
  /**
   * How many reminders the editor can set, if it's fewer than the
   * provider's {@link CalendarProvider.maxReminders}: it keeps others that
   * count too (Google's by email).
   */
  readonly maxReminders?: number;
}

/**
 * Reminders a provider keeps itself, with their snooze and dismiss state
 * (Outlook): what's dismissed or snoozed anywhere shows here too.
 */
export interface ReminderSync {
  /** Due times (ISO) of reminders of events starting in `range`; dismissed ones are left out. */
  list(
    range: DateRange,
    signal?: AbortSignal,
  ): Promise<readonly { readonly eventId: EventId; readonly fireAt: string }[]>;
  dismiss(eventId: EventId): Promise<void>;
  /** Reminds again at `until` (ISO). */
  snooze(eventId: EventId, until: string): Promise<void>;
}

/** Files of events, for providers that have them. */
export interface EventAttachments {
  /** All files of an event together (bytes); 0: files can't be added. */
  readonly maxBytes: number;
  /** How many files an event can have, if there's a limit. */
  readonly maxFiles?: number;
  /** New files go to the user's Google Drive, and guests can read them there. */
  readonly inDrive?: true;
  /** Whether files can be added yet; without `access` they always can. */
  readonly access?: () => CalendarAccess;
  /** Asks the user for what adding files needs (a popup): call it from a click. */
  readonly requestAccess?: () => Promise<void>;
  list(
    event: CalendarEvent,
    signal?: AbortSignal,
  ): Promise<readonly EventAttachment[]>;
  /** The bytes of a file without a `url`. */
  load(
    event: CalendarEvent,
    attachment: EventAttachment,
    signal?: AbortSignal,
  ): Promise<Blob>;
}

/** A change that went through, and how to take it back. */
export interface EventChange {
  /** Takes the change back (Undo); rejects with a `MailError`. */
  readonly undo: (options: WriteOptions) => Promise<void>;
}

/**
 * The calendars of one source (an account, or an iCal subscription).
 *
 * Implementations translate between the provider's API and this model, do
 * no caching and never open UI, except {@link requestAccess}. They reject
 * with a `MailError` on failure.
 */
export interface CalendarProvider {
  /** Invitations can be answered ({@link respond}). */
  readonly canRespond: boolean;
  /** Events can be created, changed and deleted (in calendars that aren't read-only). */
  readonly canEdit: boolean;
  /**
   * Whether guests hear about changes only when asked to (`ask`, Google),
   * always (`always`: Microsoft sends updates whatever you do), or never
   * (`never`: nothing can tell them, e.g. a calendar server that doesn't
   * schedule and no mail account to send from).
   */
  readonly guestNotices: "ask" | "always" | "never";
  /** How many reminders an event can have (0: they can't be set). */
  readonly maxReminders: number;
  /** What {@link EventDraft.showAs} can be. */
  readonly showAsOptions: readonly ShowAs[];
  /** Events' files, if the provider has any. */
  readonly attachments?: EventAttachments;
  /** The provider keeps reminders (and their snoozes) itself. */
  readonly reminderSync?: ReminderSync;
  /**
   * How access is gained: `consent` (the default) through
   * {@link requestAccess}; `server`: the calendar server has to be set up
   * first (the UI opens its setup instead).
   */
  readonly setup?: "consent" | "server";
  /** Current access; changes are announced through {@link subscribe}. */
  readonly access: () => CalendarAccess;
  /** Asks the user for calendar access (a popup): call it from a click. */
  readonly requestAccess: () => Promise<void>;
  readonly subscribe: (listener: () => void) => () => void;

  /** The source's calendars, the primary one first. */
  listCalendars(signal?: AbortSignal): Promise<readonly Calendar[]>;

  /** Occurrences of the given calendars that overlap `range`, repeating events expanded. */
  listEvents(
    calendarIds: readonly CalendarId[],
    range: DateRange,
    signal?: AbortSignal,
  ): Promise<readonly CalendarEvent[]>;

  /** The colours (or categories) its events can have. */
  listColors(signal?: AbortSignal): Promise<EventColors>;

  /**
   * Answers an invitation; the organizer is told as the provider usually
   * does. Resolves to the updated event.
   */
  respond(
    event: CalendarEvent,
    response: Rsvp,
    options?: RespondOptions,
  ): Promise<CalendarEvent>;

  /**
   * The event an invitation mail is about (by its UID), if it's in your
   * calendar. Providers that can answer from the mail itself (`ics`, its
   * iCalendar part) return it otherwise as an event with
   * `inCalendar: false`.
   */
  findInvitation(
    uid: string,
    signal?: AbortSignal,
    ics?: string,
  ): Promise<CalendarEvent | undefined>;

  /**
   * Takes a guest's answer mail (`METHOD:REPLY`) into your event, for
   * providers where nothing else does; resolves to the event, if it's yours
   * and has the answer now. It only counts for the guest at `sender` (the
   * mail's From address), and not if a newer one is there already.
   */
  applyReply?(
    ics: string,
    sender: string,
    signal?: AbortSignal,
  ): Promise<CalendarEvent | undefined>;

  /** An event's fields for the editor, with its series' rule. */
  loadForEdit(
    event: CalendarEvent,
    signal?: AbortSignal,
  ): Promise<EditableEvent>;

  /** Creates an event; resolves to it (its first occurrence) and its undo. */
  createEvent(
    draft: EventDraft,
    options: WriteOptions,
  ): Promise<EventChange & { readonly event: CalendarEvent }>;

  /**
   * Changes an event, or its series from this occurrence on, or all of it.
   * `colorIds` and `showAs` are the user's own, so they can change on
   * events of others too (`this` or `all`).
   * Time changes move a series by the same amount; "this and following"
   * ends the series before the occurrence and starts a new one.
   */
  updateEvent(
    event: CalendarEvent,
    changes: EventChanges,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange>;

  /** Deletes an occurrence, the series from it on, or all of it. */
  deleteEvent(
    event: CalendarEvent,
    scope: SeriesScope,
    options: WriteOptions,
  ): Promise<EventChange>;
}

/** Can't be changed: the change methods of read-only sources reject with this. */
export function readOnlyError(): MailError {
  return new MailError("unavailable", "These events can't be changed.", {
    reason: "calendarReadOnly",
  });
}

/**
 * No rule repeats on the days a series would move to ("every second
 * Tuesday" of a month): changes with this in mind reject with it before
 * anything is written.
 */
export function repeatFixedError(): MailError {
  return new MailError("unavailable", "This repeat can't move by days.", {
    reason: "repeatFixed",
  });
}

/** How a new event's time shows, as Google and Outlook have it: all-day ones as free. */
export function defaultShowAs(allDay: boolean): ShowAs {
  return allDay ? "free" : "busy";
}

/** Bytes of these files together. */
export function filesSize(files: readonly EventAttachment[]): number {
  return files.reduce((sum, file) => sum + (file.size ?? 0), 0);
}

/** Start of an event time as epoch ms (all-day dates at local midnight). */
export function timeOf(time: EventTime): number {
  if ("date" in time) {
    const [year = 0, month = 1, day = 1] = time.date.split("-").map(Number);
    return new Date(year, month - 1, day).getTime();
  }
  return Date.parse(time.dateTime);
}

/** True for all-day events. */
export function isAllDay(event: CalendarEvent): boolean {
  return "date" in event.start;
}

/**
 * What an iCalendar part of a mail is about (iMIP, RFC 6047): its `METHOD`
 * and the first event's `UID`. Undefined unless it's a request, a
 * cancellation or an answer with a UID.
 */
export function parseInvitation(
  ics: string,
):
  | { readonly uid: string; readonly method: "request" | "cancel" | "reply" }
  | undefined {
  // Long lines are folded: a line break followed by a space or tab.
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const value = (line: string) => line.slice(line.indexOf(":") + 1).trim();
  const method = lines.find((line) => /^METHOD[:;]/i.test(line));
  const start = lines.findIndex((line) => /^BEGIN:VEVENT\s*$/i.test(line));
  const uid =
    start === -1
      ? undefined
      : lines.slice(start).find((line) => /^UID[:;]/i.test(line));
  if (!method || !uid) return undefined;
  const kinds: Readonly<Record<string, "request" | "cancel" | "reply">> = {
    REQUEST: "request",
    CANCEL: "cancel",
    REPLY: "reply",
  };
  const kind = kinds[value(method).toUpperCase()];
  const id = value(uid);
  return kind && id ? { uid: id, method: kind } : undefined;
}
