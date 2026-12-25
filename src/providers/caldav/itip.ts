/**
 * Invitations, updates, cancellations and answers as mail (iMIP, RFC 6047
 * over iTIP, RFC 5546), for calendar servers that don't send them
 * themselves: the iCalendar part with its `METHOD`, and a short text in
 * the app's language next to it.
 */
import type { Rsvp } from "../../core/calendar";
import type { EmailAddress } from "../../core/model";
import type { CalendarMail } from "../../core/provider";
import {
  absent,
  calendarAddress,
  eventTime,
  expandEvents,
  findOverride,
  masterOf,
  overrideFor,
  serialize,
  type Ical,
  type IcalComponent,
  type IcalTime,
  type WriteContext,
} from "../ical/icalendar";

/** Sends a calendar mail from one of the user's accounts. */
export type CalendarMailer = (mail: CalendarMail) => Promise<void>;

/** What the mails say, in the app's language (wired in `src/app`). */
export interface ItipTexts {
  /** BCP 47, for dates and times. */
  readonly locale: string;
  readonly request: (title: string) => string;
  readonly update: (title: string) => string;
  readonly cancel: (title: string) => string;
  readonly reply: (name: string, answer: Rsvp, title: string) => string;
  /** "When", "Where" and "Organizer" in the text. */
  readonly when: string;
  readonly where: string;
  readonly organizer: string;
}

const lower = (value: unknown) =>
  (typeof value === "string" ? value : "")
    .replace(/^mailto:/i, "")
    .trim()
    .toLowerCase();

/** The guests of an object's events (not the user, not the organizer), by address. */
export function guestsOf(
  root: IcalComponent,
  me: ReadonlySet<string>,
): EmailAddress[] {
  const found = new Map<string, EmailAddress>();
  for (const vevent of root.getAllSubcomponents("vevent")) {
    const organizer = lower(vevent.getFirstPropertyValue("organizer"));
    for (const property of vevent.getAllProperties("attendee")) {
      const address = calendarAddress(
        property.getFirstValue(),
        property.getParameter("cn"),
      );
      if (!address) continue;
      const key = address.address.toLowerCase();
      if (me.has(key) || key === organizer) continue;
      found.set(key, address);
    }
  }
  return [...found.values()];
}

/** The organizer of an object's events, if it has one. */
export function organizerOf(root: IcalComponent): EmailAddress | undefined {
  for (const vevent of root.getAllSubcomponents("vevent")) {
    const property = vevent.getFirstProperty("organizer");
    const address = calendarAddress(
      property?.getFirstValue(),
      property?.getParameter("cn"),
    );
    if (address) return address;
  }
  return undefined;
}

/**
 * Whether the user's client sends the mails for this object: RFC 6638's
 * `SCHEDULE-AGENT=CLIENT` on its organizer (set on invitations added from
 * mail, so a scheduling server doesn't answer a second time).
 */
export function clientScheduled(root: IcalComponent): boolean {
  return root
    .getAllSubcomponents("vevent")
    .some(
      (vevent) =>
        String(
          absent(
            vevent
              .getFirstProperty("organizer")
              ?.getParameter("schedule-agent"),
          ) ?? "",
        ).toUpperCase() === "CLIENT",
    );
}

/** Marks an object's organizer as handled by the client (see {@link clientScheduled}). */
export function markClientScheduled(root: IcalComponent): void {
  for (const vevent of root.getAllSubcomponents("vevent"))
    vevent
      .getFirstProperty("organizer")
      ?.setParameter("schedule-agent", "CLIENT");
}

/** A copy of an object as an iTIP message with this `METHOD`. */
function message(
  ICAL: Ical,
  root: IcalComponent,
  method: "REQUEST" | "CANCEL" | "REPLY",
): IcalComponent {
  const copy = ICAL.Component.fromString(root.toString());
  copy.updatePropertyWithValue("method", method);
  for (const vevent of copy.getAllSubcomponents("vevent"))
    for (const attendee of vevent.getAllProperties("attendee"))
      attendee.removeParameter(ANSWERED);
  return copy;
}

/**
 * Parameter of an attendee: the `DTSTAMP` of the answer their `PARTSTAT` is
 * from, so opening an earlier answer again doesn't bring it back.
 */
const ANSWERED = "x-action0-answered";

/** What a guest can answer (RFC 5545, 3.2.12). */
const ANSWERS = new Set(["ACCEPTED", "TENTATIVE", "DECLINED", "DELEGATED"]);

/**
 * Takes a guest's answer (`METHOD:REPLY`, RFC 5546 3.2.3) into the user's
 * event `root`. It only counts for the guest who sent the mail (`sender`,
 * its From address), as anyone could write anyone else's answer into one;
 * for the occurrence it names, or the whole event if it names none; and
 * only if it's newer than the last one taken in (`DTSTAMP`). The event's
 * own `SEQUENCE` doesn't matter: it also goes up for changes the guests
 * weren't told about, and their answers still count then.
 *
 * Returns `new` if it changed the event, `known` if the event has the
 * answer already, and undefined if there was nothing to take in.
 */
export function takeAnswer(
  context: WriteContext,
  root: IcalComponent,
  reply: IcalComponent,
  sender: string,
): "new" | "known" | undefined {
  const master = masterOf(root);
  const method = String(reply.getFirstPropertyValue("method") ?? "");
  if (!master || method.toUpperCase() !== "REPLY") return undefined;
  const uid = master.getFirstPropertyValue("uid");
  const answers = reply
    .getAllSubcomponents("vevent")
    .filter((vevent) => vevent.getFirstPropertyValue("uid") === uid);
  let taken: "new" | "known" | undefined;
  const take = (answer: IcalComponent, target: IcalComponent) => {
    const status = String(
      absent(attendeeOf(answer, sender)?.getParameter("partstat")) ?? "",
    ).toUpperCase();
    const guest = attendeeOf(target, sender);
    if (!guest || !ANSWERS.has(status)) return;
    const stamp = stampOf(answer);
    const last = absent(guest.getParameter(ANSWERED));
    const same = guest.getParameter("partstat") === status;
    if (same && (stamp === undefined || stamp === last)) {
      taken ??= "known";
      return;
    }
    if (typeof last === "string" && stamp !== undefined && stamp <= last)
      return;
    let own = target;
    const planned = occurrenceOf(answer);
    if (planned && target === master && !master.hasProperty("recurrence-id")) {
      // Only this occurrence: it gets a VEVENT of its own.
      const occurrence = occurrencesAt(context.ICAL, root, planned)[0];
      if (!occurrence) return;
      own = overrideFor(
        context,
        root,
        master,
        planned,
        occurrence.start,
        occurrence.end,
      );
    }
    const entry = attendeeOf(own, sender);
    entry?.setParameter("partstat", status);
    if (stamp !== undefined) entry?.setParameter(ANSWERED, stamp);
    taken = "new";
  };
  // The answer for the whole event first: one for an occurrence is more exact.
  for (const answer of answers)
    if (!occurrenceOf(answer))
      for (const target of root.getAllSubcomponents("vevent"))
        take(answer, target);
  for (const answer of answers) {
    const planned = occurrenceOf(answer);
    if (!planned) continue;
    const target =
      findOverride(root, master, planned) ??
      (occurrencesAt(context.ICAL, root, planned).length > 0
        ? master
        : undefined);
    if (target) take(answer, target);
  }
  return taken;
}

/** The occurrence a VEVENT is about, if it's not the whole event. */
const occurrenceOf = (vevent: IcalComponent) =>
  vevent.getFirstPropertyValue("recurrence-id") as IcalTime | null;

/** The occurrences of a series planned at `planned` (one or none). */
function occurrencesAt(ICAL: Ical, root: IcalComponent, planned: IcalTime) {
  const at = planned.toJSDate().getTime();
  return expandEvents(ICAL, root, at, at + 1).filter(
    (occurrence) => occurrence.recurrenceId?.toJSDate().getTime() === at,
  );
}

const attendeeOf = (vevent: IcalComponent, address: string) =>
  vevent
    .getAllProperties("attendee")
    .find((property) => lower(property.getFirstValue()) === lower(address));

/** When an answer was given, as `20261010T080000Z` (which sorts by time). */
function stampOf(answer: IcalComponent): string | undefined {
  const stamp = answer.getFirstPropertyValue("dtstamp") as IcalTime | null;
  return stamp
    ?.toJSDate()
    .toISOString()
    .replace(/[-:]|\.\d+/g, "");
}

/** An invitation or update of the whole object, to these guests. */
export function requestMail(
  ICAL: Ical,
  root: IcalComponent,
  from: EmailAddress,
  to: readonly EmailAddress[],
  texts: ItipTexts,
  update: boolean,
): CalendarMail {
  const copy = message(ICAL, root, "REQUEST");
  const title = titleOf(root);
  return mail(
    from,
    to,
    update ? texts.update(title) : texts.request(title),
    summary(root, texts),
    { method: "REQUEST", ics: serialize(copy) },
  );
}

/**
 * A cancellation: of the whole object, or of the occurrences planned at
 * `recurrenceIds`, to these guests.
 */
export function cancelMail(
  ICAL: Ical,
  root: IcalComponent,
  from: EmailAddress,
  to: readonly EmailAddress[],
  texts: ItipTexts,
  recurrenceIds: readonly IcalTime[] = [],
): CalendarMail {
  const copy = message(ICAL, root, "CANCEL");
  const vevents = copy.getAllSubcomponents("vevent");
  const master =
    vevents.find((vevent) => !vevent.hasProperty("recurrence-id")) ??
    vevents[0];
  for (const vevent of vevents) copy.removeSubcomponent(vevent);
  const cancelled = (vevent: IcalComponent) => {
    vevent.updatePropertyWithValue("status", "CANCELLED");
    // Guests taken off the event still need to see who cancels, and for whom.
    if (!vevent.hasProperty("organizer")) {
      const organizer = vevent.addPropertyWithValue(
        "organizer",
        `mailto:${from.address}`,
      );
      if (from.name) organizer.setParameter("cn", from.name);
    }
    const listed = new Set(
      vevent
        .getAllProperties("attendee")
        .map((property) => lower(property.getFirstValue())),
    );
    for (const guest of to)
      if (!listed.has(guest.address.toLowerCase())) {
        const attendee = vevent.addPropertyWithValue(
          "attendee",
          `mailto:${guest.address}`,
        );
        if (guest.name) attendee.setParameter("cn", guest.name);
      }
    for (const name of ["rrule", "exdate", "valarm"])
      vevent.removeAllProperties(name);
    for (const alarm of vevent.getAllSubcomponents("valarm"))
      vevent.removeSubcomponent(alarm);
    copy.addSubcomponent(vevent);
  };
  if (master && recurrenceIds.length === 0) cancelled(master);
  else if (master)
    for (const id of recurrenceIds) {
      const one = ICAL.Component.fromString(master.toString());
      one.removeAllProperties("rrule");
      one.removeAllProperties("exdate");
      const property = one.addPropertyWithValue("recurrence-id", id);
      const tzid = absent(id.zone)?.tzid;
      if (!id.isDate && tzid && tzid !== "UTC" && tzid !== "floating")
        property.setParameter("tzid", tzid);
      cancelled(one);
    }
  const title = titleOf(root);
  return mail(from, to, texts.cancel(title), summary(root, texts), {
    method: "CANCEL",
    ics: serialize(copy),
  });
}

/**
 * The user's answer to the organizer: their attendee entry only, sent
 * from that address (with `name` where the entry has none).
 */
export function replyMail(
  ICAL: Ical,
  root: IcalComponent,
  me: ReadonlySet<string>,
  answer: Rsvp,
  texts: ItipTexts,
  name?: string,
): CalendarMail | undefined {
  const organizer = organizerOf(root);
  if (!organizer) return undefined;
  const copy = message(ICAL, root, "REPLY");
  let from: EmailAddress | undefined;
  for (const vevent of copy.getAllSubcomponents("vevent")) {
    for (const alarm of vevent.getAllSubcomponents("valarm"))
      vevent.removeSubcomponent(alarm);
    for (const property of vevent.getAllProperties("attendee")) {
      const address = calendarAddress(
        property.getFirstValue(),
        property.getParameter("cn"),
      );
      if (address && me.has(address.address.toLowerCase())) from ??= address;
      else vevent.removeProperty(property);
    }
  }
  if (!from) return undefined;
  if (!from.name && name) from = { ...from, name };
  const title = titleOf(root);
  return mail(
    from,
    [organizer],
    texts.reply(from.name ?? from.address, answer, title),
    summary(root, texts),
    { method: "REPLY", ics: serialize(copy) },
  );
}

function titleOf(root: IcalComponent): string {
  const master = root.getAllSubcomponents("vevent")[0];
  return String(master?.getFirstPropertyValue("summary") ?? "");
}

/** When, where and who, for the text of the mail. */
function summary(root: IcalComponent, texts: ItipTexts): string[] {
  const master = root.getAllSubcomponents("vevent")[0];
  if (!master) return [];
  const lines: string[] = [];
  const start = master.getFirstPropertyValue("dtstart") as IcalTime | null;
  if (start) {
    const time = eventTime(start);
    const format = new Intl.DateTimeFormat(
      texts.locale,
      "date" in time
        ? { dateStyle: "full" }
        : { dateStyle: "full", timeStyle: "long" },
    );
    const date =
      "date" in time
        ? new Date(`${time.date}T00:00:00`)
        : new Date(time.dateTime);
    lines.push(`${texts.when}: ${format.format(date)}`);
  }
  const location = master.getFirstPropertyValue("location");
  if (typeof location === "string" && location)
    lines.push(`${texts.where}: ${location}`);
  const organizer = organizerOf(root);
  if (organizer)
    lines.push(
      `${texts.organizer}: ${organizer.name ? `${organizer.name} <${organizer.address}>` : organizer.address}`,
    );
  return lines;
}

function mail(
  from: EmailAddress,
  to: readonly EmailAddress[],
  subject: string,
  lines: readonly string[],
  calendar: CalendarMail["calendar"],
): CalendarMail {
  const all = [subject, "", ...lines];
  const html = all
    .map((line) =>
      line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    )
    .map((line, index) => (index === 0 ? `<p><b>${line}</b></p>` : line))
    .join("<br>");
  return {
    from,
    to,
    subject,
    text: all.join("\n"),
    html: `<div>${html}</div>`,
    calendar,
  };
}
