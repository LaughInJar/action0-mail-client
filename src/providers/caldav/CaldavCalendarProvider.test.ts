import { describe, expect, it, vi } from "vitest";
import {
  asCalendarId,
  type CalendarEvent,
  type EventDraft,
  type UnsentMail,
} from "../../core/calendar";
import { isMailError } from "../../core/errors";
import type { CalendarMail } from "../../core/provider";
import {
  DAV_HOME,
  fakeDavServer,
  icsEvent,
  type FakeDavOptions,
} from "../../test/davServer";
import { CaldavCalendarProvider } from "./CaldavCalendarProvider";
import type { ItipTexts } from "./itip";
import { createCalendarServers } from "./servers";

const KEY = "imap:me@example.com";
const PERSONAL = asCalendarId(`${DAV_HOME}personal/`);
const OCTOBER = {
  from: "2026-10-01T00:00:00.000Z",
  to: "2026-11-01T00:00:00.000Z",
};

const texts: ItipTexts = {
  locale: "en-US",
  request: (title) => `Invitation: ${title}`,
  update: (title) => `Updated: ${title}`,
  cancel: (title) => `Cancelled: ${title}`,
  reply: (name, answer, title) => `${name} ${answer}: ${title}`,
  when: "When",
  where: "Where",
  organizer: "Organizer",
};

async function setup(
  options: FakeDavOptions = {},
  extra: {
    mailer?: boolean;
    now?: () => number;
    /** Sending fails while this says so. */
    mailFails?: () => boolean;
  } = {},
) {
  const server = fakeDavServer({ connected: [KEY], ...options });
  const servers = createCalendarServers(server.bridge);
  await servers.ready;
  const mails: CalendarMail[] = [];
  const provider = new CaldavCalendarProvider({
    bridge: server.bridge,
    key: KEY,
    servers,
    identity: () => ({
      me: { name: "Me", address: "me@example.com" },
      addresses: ["me@example.com"],
    }),
    mailerFor: (address) =>
      extra.mailer === false || address.toLowerCase() !== "me@example.com"
        ? undefined
        : (mail) => {
            if (extra.mailFails?.())
              return Promise.reject(new Error("The mail server said no."));
            mails.push(mail);
            return Promise.resolve();
          },
    texts: () => texts,
    ...(extra.now ? { now: extra.now } : {}),
  });
  return { server, servers, provider, mails };
}

const weekly = icsEvent({
  uid: "standup",
  start: "20261005T070000Z",
  end: "20261005T073000Z",
  summary: "Standup",
  extra: ["RRULE:FREQ=WEEKLY;COUNT=4"],
});

const draft: EventDraft = {
  calendarId: PERSONAL,
  title: "Lunch",
  start: { dateTime: "2026-10-14T10:00:00.000Z", timeZone: "Europe/Vienna" },
  end: { dateTime: "2026-10-14T11:00:00.000Z", timeZone: "Europe/Vienna" },
  location: "",
  descriptionHtml: "",
  guests: [],
  videoCall: false,
  repeat: null,
  reminders: [],
  colorIds: [],
  showAs: "busy",
  attachments: [],
};

const titles = (events: readonly CalendarEvent[]) =>
  events.map((event) => event.title).sort();

describe("CaldavCalendarProvider", () => {
  it("lists the server's event calendars, writable ones first as the primary", async () => {
    const { provider } = await setup({
      calendars: [
        { name: "holidays", displayName: "Holidays", readOnly: true },
        { name: "personal", displayName: "Personal", color: "#33b679ff" },
      ],
    });
    expect(provider.access()).toBe("granted");
    expect(await provider.listCalendars()).toEqual([
      expect.objectContaining({
        name: "Holidays",
        readOnly: true,
        primary: false,
      }),
      expect.objectContaining({
        id: PERSONAL,
        name: "Personal",
        color: "#33b679",
        readOnly: false,
        primary: true,
      }),
    ]);
  });

  it("is missing until the server is set up", async () => {
    const { provider } = await setup({ connected: [] });
    expect(provider.access()).toBe("missing");
    expect(provider.setup).toBe("server");
  });

  it("expands series and follows changes made elsewhere, with the change list or ETags", async () => {
    for (const syncable of [true, false]) {
      let now = 0;
      const { provider, server } = await setup(
        { syncable, objects: { personal: { "standup.ics": weekly } } },
        { now: () => now },
      );
      await provider.listCalendars();
      const first = await provider.listEvents([PERSONAL], OCTOBER);
      expect(first.map((event) => event.title)).toEqual(
        Array(4).fill("Standup"),
      );
      expect(first[0]).toMatchObject({ recurring: true, organizedByMe: true });

      server.edit(
        "personal",
        "lunch.ics",
        icsEvent({
          uid: "lunch",
          start: "20261014T100000Z",
          end: "20261014T110000Z",
          summary: "Lunch",
        }),
      );
      server.remove("personal", "standup.ics");
      // Checked again once it's a while ago.
      now += 60_000;
      expect(titles(await provider.listEvents([PERSONAL], OCTOBER))).toEqual([
        "Lunch",
      ]);
    }
  });

  it("creates, changes and deletes events, each undoable", async () => {
    const { provider, server } = await setup();
    await provider.listCalendars();
    const created = await provider.createEvent(draft, { notify: false });
    const [file] = Object.keys(server.files("personal"));
    expect(server.text("personal", file!)).toContain(
      "DTSTART;TZID=Europe/Vienna:20261014T120000",
    );
    expect(created.event).toMatchObject({
      title: "Lunch",
      calendarId: PERSONAL,
    });

    const changed = await provider.updateEvent(
      created.event,
      { title: "Long lunch" },
      "all",
      { notify: false },
    );
    expect(server.text("personal", file!)).toContain("SUMMARY:Long lunch");
    await changed.undo({ notify: false });
    expect(server.text("personal", file!)).toContain("SUMMARY:Lunch");

    const deleted = await provider.deleteEvent(created.event, "all", {
      notify: false,
    });
    expect(server.files("personal")).toEqual({});
    await deleted.undo({ notify: false });
    expect(Object.keys(server.files("personal"))).toEqual([file]);

    await created.undo({ notify: false });
    expect(server.files("personal")).toEqual({});
  });

  it("changes one occurrence, the following ones, or a whole series", async () => {
    const { provider, server } = await setup({
      objects: { personal: { "standup.ics": weekly } },
    });
    await provider.listCalendars();
    const events = await provider.listEvents([PERSONAL], OCTOBER);
    const [, second, third] = events;

    await provider.updateEvent(second!, { title: "Retro" }, "this", {
      notify: false,
    });
    expect(
      (await provider.listEvents([PERSONAL], OCTOBER)).map((e) => e.title),
    ).toEqual(["Standup", "Retro", "Standup", "Standup"]);

    // From the third on: a new series of its own (two left of COUNT=4).
    await provider.updateEvent(third!, { title: "Daily" }, "following", {
      notify: false,
    });
    expect(Object.keys(server.files("personal"))).toHaveLength(2);
    const after = await provider.listEvents([PERSONAL], OCTOBER);
    expect(after.map((e) => e.title).sort()).toEqual([
      "Daily",
      "Daily",
      "Retro",
      "Standup",
    ]);
    expect(server.text("personal", "standup.ics")).toContain("UNTIL=");

    // Deleting one occurrence of the first series.
    const standup = after.find((e) => e.title === "Standup")!;
    await provider.deleteEvent(standup, "this", { notify: false });
    expect(server.text("personal", "standup.ics")).toContain("EXDATE");
  });

  it("keeps colour, free time and files, also in a series that's split", async () => {
    const { provider, server } = await setup({
      objects: { personal: { "standup.ics": weekly } },
    });
    await provider.listCalendars();
    const third = (await provider.listEvents([PERSONAL], OCTOBER))[2]!;
    const change = await provider.updateEvent(
      third,
      {
        colorIds: ["crimson"],
        showAs: "free",
        attachments: {
          added: [
            {
              id: "f1",
              name: "Notes.txt",
              mimeType: "text/plain",
              size: 5,
              content: new Blob(["hello"], { type: "text/plain" }),
            },
          ],
          removed: [],
        },
      },
      "following",
      { notify: false },
    );
    const events = await provider.listEvents([PERSONAL], OCTOBER);
    expect(events.map(({ showAs = "busy" }) => showAs)).toEqual([
      "busy",
      "busy",
      "free",
      "free",
    ]);
    const last = events.at(-1)!;
    expect(last).toMatchObject({ color: "#d50000", hasAttachments: true });
    const [file] = await provider.attachments.list(last);
    expect(await (await provider.attachments.load(last, file!)).text()).toBe(
      "hello",
    );
    const { draft: loaded } = await provider.loadForEdit(last);
    expect(loaded).toMatchObject({
      colorIds: ["crimson"],
      showAs: "free",
      attachments: [{ name: "Notes.txt" }],
    });
    await change.undo({ notify: false });
    expect(server.text("personal", "standup.ics")).toBe(weekly);
  });

  it("loads files kept on the server itself, and only links to others", async () => {
    const own = `${DAV_HOME}attachments/plan.pdf`;
    const { provider, server } = await setup({
      objects: {
        personal: {
          "lunch.ics": icsEvent({
            uid: "lunch",
            start: "20261014T100000Z",
            end: "20261014T110000Z",
            summary: "Lunch",
            extra: [
              `ATTACH;FMTTYPE=application/pdf;FILENAME=Plan.pdf;MANAGED-ID=1:${own}`,
              "ATTACH:https://elsewhere.example/menu.pdf",
            ],
          }),
        },
      },
    });
    server.intercept((request) =>
      request.method === "GET" && request.url === own
        ? {
            status: 200,
            headers: {},
            body: "",
            bytes: new TextEncoder().encode("%PDF"),
          }
        : undefined,
    );
    await provider.listCalendars();
    const [lunch] = await provider.listEvents([PERSONAL], OCTOBER);
    const files = await provider.attachments.list(lunch!);
    expect(files).toEqual([
      { id: own, name: "Plan.pdf", mimeType: "application/pdf" },
      expect.objectContaining({ url: "https://elsewhere.example/menu.pdf" }),
    ]);
    const plan = await provider.attachments.load(lunch!, files[0]!);
    expect(await plan.text()).toBe("%PDF");
    // The login goes nowhere else, whatever is asked for.
    await expect(
      provider.attachments.load(lunch!, files[1]!),
    ).rejects.toMatchObject({ reason: "noContent" });
  });

  it("says when the server has no room for an event's files", async () => {
    const { provider, server } = await setup();
    await provider.listCalendars();
    server.intercept((request) =>
      request.method === "PUT"
        ? { status: 413, headers: {}, body: "" }
        : undefined,
    );
    await expect(
      provider.createEvent(
        {
          ...draft,
          attachments: [
            {
              id: "f1",
              name: "Notes.txt",
              mimeType: "text/plain",
              content: new Blob(["hello"]),
            },
          ],
        },
        { notify: false },
      ),
    ).rejects.toMatchObject({ reason: "eventFilesTooBig" });
  });

  it("leaves a colour of your own out of the mails to guests", async () => {
    const { provider, mails } = await setup();
    await provider.listCalendars();
    await provider.createEvent(
      {
        ...draft,
        guests: [{ address: "anna@example.org" }],
        colorIds: ["gold"],
      },
      { notify: true },
    );
    expect(mails[0]?.calendar.ics).not.toContain("COLOR");
  });

  it("refuses to overwrite a change made elsewhere and says so", async () => {
    const { provider, server } = await setup({
      objects: {
        personal: {
          "lunch.ics": icsEvent({
            uid: "lunch",
            start: "20261014T100000Z",
            end: "20261014T110000Z",
            summary: "Lunch",
          }),
        },
      },
    });
    await provider.listCalendars();
    const [lunch] = await provider.listEvents([PERSONAL], OCTOBER);
    server.edit(
      "personal",
      "lunch.ics",
      icsEvent({
        uid: "lunch",
        start: "20261014T100000Z",
        end: "20261014T110000Z",
        summary: "Lunch with Anna",
      }),
    );
    const error: unknown = await provider
      .updateEvent(lunch!, { title: "Mine" }, "all", { notify: false })
      .catch((e: unknown) => e);
    expect(isMailError(error) && error.reason).toBe("eventChanged");
    expect(server.text("personal", "lunch.ics")).toContain("Lunch with Anna");
    // The calendar was read again.
    expect(titles(await provider.listEvents([PERSONAL], OCTOBER))).toEqual([
      "Lunch with Anna",
    ]);
  });

  it("invites guests by mail when the server doesn't, only when asked to", async () => {
    const { provider, mails } = await setup();
    expect(provider.guestNotices).toBe("ask");
    await provider.listCalendars();
    const guests = [{ name: "Anna", address: "anna@example.org" }];
    const quiet = await provider.createEvent(
      { ...draft, guests },
      { notify: false },
    );
    expect(mails).toEqual([]);
    const created = await provider.createEvent(
      { ...draft, title: "Planning", guests },
      { notify: true },
    );
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({
      from: { address: "me@example.com" },
      to: guests,
      subject: "Invitation: Planning",
      calendar: { method: "REQUEST" },
    });
    expect(mails[0]?.calendar.ics).toContain("METHOD:REQUEST");

    await provider.updateEvent(created.event, { guests: [] }, "all", {
      notify: true,
    });
    expect(mails[1]).toMatchObject({
      to: guests,
      calendar: { method: "CANCEL" },
    });
    await provider.deleteEvent(quiet.event, "all", { notify: true });
    expect(mails.at(-1)?.calendar.method).toBe("CANCEL");
  });

  it("leaves guests to a server that schedules, and says when nobody can tell them", async () => {
    const scheduling = await setup({ scheduling: true });
    expect(scheduling.provider.guestNotices).toBe("always");
    await scheduling.provider.listCalendars();
    await scheduling.provider.createEvent(
      { ...draft, guests: [{ address: "anna@example.org" }] },
      { notify: true },
    );
    expect(scheduling.mails).toEqual([]);

    const unsent = await setup({}, { mailer: false });
    expect(unsent.provider.guestNotices).toBe("never");
  });

  it("answers an invitation from a mail: saved with the answer, the reply sent by mail", async () => {
    const { provider, server, mails } = await setup({ scheduling: true });
    await provider.listCalendars();
    const invitation = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:review-1",
      "DTSTAMP:20261001T000000Z",
      "DTSTART:20261020T100000Z",
      "DTEND:20261020T110000Z",
      "SUMMARY:Review",
      "ORGANIZER;CN=Anna:mailto:anna@example.org",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.com",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const found = await provider.findInvitation(
      "review-1",
      undefined,
      invitation,
    );
    expect(found).toMatchObject({
      title: "Review",
      inCalendar: false,
      myResponse: "needsAction",
      calendarId: PERSONAL,
    });
    expect(await provider.findInvitation("review-1")).toBeUndefined();

    const answered = await provider.respond(found!, "accepted");
    expect(answered).toMatchObject({ myResponse: "accepted" });
    expect(answered.inCalendar).toBeUndefined();
    const saved = server.text("personal", "review-1.ics") ?? "";
    expect(saved).toContain("PARTSTAT=ACCEPTED");
    expect(saved).toContain("SCHEDULE-AGENT=CLIENT");
    expect(saved).not.toContain("METHOD");
    // Added from a mail, so the answer goes by mail even here.
    expect(mails).toEqual([
      expect.objectContaining({
        to: [{ name: "Anna", address: "anna@example.org" }],
        calendar: expect.objectContaining({ method: "REPLY" }) as unknown,
      }),
    ]);
    expect(await provider.findInvitation("review-1")).toMatchObject({
      myResponse: "accepted",
    });
  });

  it("lets a scheduling server answer invitations it put into the calendar", async () => {
    const send = vi.fn();
    const { provider, server, mails } = await setup({
      scheduling: true,
      objects: {
        personal: {
          "inv.ics": icsEvent({
            uid: "inv",
            start: "20261020T100000Z",
            end: "20261020T110000Z",
            summary: "Board",
            extra: [
              "ORGANIZER:mailto:boss@example.org",
              "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@example.com",
            ],
          }),
        },
      },
    });
    await provider.listCalendars();
    const [event] = await provider.listEvents([PERSONAL], OCTOBER);
    expect(event).toMatchObject({
      organizedByMe: false,
      myResponse: "needsAction",
    });
    await provider.respond(event!, "declined");
    expect(server.text("personal", "inv.ics")).toContain("PARTSTAT=DECLINED");
    expect(mails).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("takes a guest's answer mail into the event when it sends the mails itself", async () => {
    const { provider, server, mails } = await setup();
    await provider.listCalendars();
    const { event } = await provider.createEvent(
      { ...draft, guests: [{ address: "anna@example.org" }] },
      { notify: false },
    );
    const reply = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REPLY",
      "BEGIN:VEVENT",
      `UID:${event.uid ?? ""}`,
      "DTSTAMP:20261010T000000Z",
      "DTSTART:20261014T100000Z",
      "ORGANIZER:mailto:me@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:anna@example.org",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const updated = await provider.applyReply(reply, "Anna@example.org");
    expect(updated?.attendees).toEqual([
      expect.objectContaining({ response: "accepted" }),
    ]);
    const [file] = Object.keys(server.files("personal"));
    const text = server.text("personal", file!)?.replace(/\r?\n /g, "");
    expect(text).toContain("PARTSTAT=ACCEPTED");
    // When it was given is action0's own note: guests don't get it.
    expect(text).toContain("X-ACTION0-ANSWERED=20261010T000000Z");
    await provider.updateEvent(updated!, { location: "Room 2" }, "all", {
      notify: true,
    });
    expect(mails).toHaveLength(1);
    expect(mails[0]?.calendar.ics).toContain("PARTSTAT=ACCEPTED");
    expect(mails[0]?.calendar.ics).not.toContain("X-ACTION0");
  });

  describe("series", () => {
    const events = async (provider: CaldavCalendarProvider) =>
      (await provider.listEvents([PERSONAL], OCTOBER)).map((event) => [
        event.title,
        "dateTime" in event.start && event.start.dateTime,
        "dateTime" in event.end && event.end.dateTime,
      ]);

    it("keep the length of events given as a duration", async () => {
      const { provider, server } = await setup({
        objects: {
          personal: {
            "team.ics": weekly
              .replace("UID:standup", "UID:team")
              .replace("DTEND:20261005T073000Z", "DURATION:PT30M"),
          },
        },
      });
      await provider.listCalendars();
      const third = (await provider.listEvents([PERSONAL], OCTOBER))[2]!;
      // The third one an hour later and a quarter of an hour longer.
      await provider.updateEvent(
        third,
        {
          start: { dateTime: "2026-10-19T08:00:00.000Z", timeZone: "UTC" },
          end: { dateTime: "2026-10-19T08:45:00.000Z", timeZone: "UTC" },
        },
        "all",
        { notify: false },
      );
      expect((await events(provider)).slice(0, 2)).toEqual([
        ["Standup", "2026-10-05T08:00:00.000Z", "2026-10-05T08:45:00.000Z"],
        ["Standup", "2026-10-12T08:00:00.000Z", "2026-10-12T08:45:00.000Z"],
      ]);
      expect(server.text("personal", "team.ics")).not.toContain("DURATION");
    });

    it("count deleted occurrences when they're split", async () => {
      const { provider, server } = await setup({
        objects: { personal: { "standup.ics": weekly } },
      });
      await provider.listCalendars();
      const [, second] = await provider.listEvents([PERSONAL], OCTOBER);
      await provider.deleteEvent(second!, "this", { notify: false });
      const [, third] = await provider.listEvents([PERSONAL], OCTOBER);
      await provider.updateEvent(third!, { title: "Daily" }, "following", {
        notify: false,
      });
      // Four planned, two of them (one deleted) before the split.
      const [file] = Object.keys(server.files("personal")).filter(
        (name) => name !== "standup.ics",
      );
      expect(server.text("personal", file!)).toContain("COUNT=2");
      expect((await events(provider)).map(([title]) => title)).toEqual([
        "Standup",
        "Daily",
        "Daily",
      ]);
    });

    it("lose nothing when the second step of a split fails", async () => {
      const { provider, server } = await setup({
        objects: { personal: { "standup.ics": weekly } },
      });
      await provider.listCalendars();
      const [, , third] = await provider.listEvents([PERSONAL], OCTOBER);
      server.intercept((request) =>
        request.method === "PUT" && request.url.endsWith("standup.ics")
          ? { status: 507, headers: {}, body: "" }
          : undefined,
      );
      await expect(
        provider.updateEvent(third!, { title: "Daily" }, "following", {
          notify: false,
        }),
      ).rejects.toMatchObject({ status: 507 });
      expect(server.files("personal")).toEqual({ "standup.ics": weekly });
      expect((await events(provider)).map(([title]) => title)).toEqual(
        Array(4).fill("Standup"),
      );
    });

    it("say when their repeat can't move to another day", async () => {
      const monthly = icsEvent({
        uid: "board",
        start: "20261013T070000Z",
        end: "20261013T080000Z",
        summary: "Board",
        extra: ["RRULE:FREQ=MONTHLY;BYDAY=2TU"],
      });
      const { provider, server } = await setup({
        objects: { personal: { "board.ics": monthly } },
      });
      await provider.listCalendars();
      const [board] = await provider.listEvents([PERSONAL], OCTOBER);
      await expect(
        provider.updateEvent(
          board!,
          {
            start: { dateTime: "2026-10-14T07:00:00.000Z", timeZone: "UTC" },
            end: { dateTime: "2026-10-14T08:00:00.000Z", timeZone: "UTC" },
          },
          "all",
          { notify: false },
        ),
      ).rejects.toMatchObject({ reason: "repeatFixed" });
      expect(server.files("personal")).toEqual({ "board.ics": monthly });
    });
  });

  describe("mails to guests", () => {
    const ANNA = "anna@example.org";
    const team = icsEvent({
      uid: "team",
      start: "20261005T070000Z",
      end: "20261005T073000Z",
      summary: "Team",
      extra: [
        "RRULE:FREQ=WEEKLY;COUNT=4",
        "SEQUENCE:2",
        "ORGANIZER:mailto:me@example.com",
        `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${ANNA}`,
      ],
    });
    const start = async (mailFails?: () => boolean) => {
      const made = await setup(
        { objects: { personal: { "team.ics": team } } },
        mailFails ? { mailFails } : {},
      );
      await made.provider.listCalendars();
      const events = await made.provider.listEvents([PERSONAL], OCTOBER);
      return { ...made, events };
    };
    const sequenceOf = (text: string | undefined) =>
      Math.max(
        ...[...(text ?? "").matchAll(/SEQUENCE:(\d+)/g)].map((m) =>
          Number(m[1]),
        ),
      );

    it("about one occurrence describe that one only", async () => {
      const { provider, mails, events } = await start();
      const third = events[2]!;
      await provider.updateEvent(third, { location: "Room 7" }, "this", {
        notify: true,
      });
      expect(mails).toHaveLength(1);
      expect(mails[0]).toMatchObject({ subject: "Updated: Team" });
      expect(mails[0]?.text).toContain("October 19, 2026");
      const changed = mails[0]?.calendar.ics ?? "";
      expect(changed.match(/BEGIN:VEVENT/g)).toHaveLength(1);
      expect(changed).toContain("RECURRENCE-ID:20261019T070000Z");
      expect(changed).toContain("Room 7");
      expect(changed).not.toContain("RRULE");

      const fourth = events[3]!;
      await provider.deleteEvent(fourth, "this", { notify: true });
      expect(mails).toHaveLength(2);
      expect(mails[1]).toMatchObject({ subject: "Cancelled: Team" });
      expect(mails[1]?.text).toContain("October 26, 2026");
      const cancelled = mails[1]?.calendar.ics ?? "";
      expect(cancelled.match(/BEGIN:VEVENT/g)).toHaveLength(1);
      expect(cancelled).toContain("RECURRENCE-ID:20261026T070000Z");
      expect(cancelled).toContain("DTSTART:20261026T070000Z");
      expect(cancelled).toContain("STATUS:CANCELLED");
    });

    it("say it's an update where they know the event, and raise its version", async () => {
      const { provider, mails, events, server } = await start();
      const change = await provider.deleteEvent(events[2]!, "following", {
        notify: true,
      });
      expect(mails.map((mail) => mail.subject)).toEqual(["Updated: Team"]);
      expect(sequenceOf(mails[0]?.calendar.ics)).toBe(3);

      await change.undo({ notify: true });
      expect(mails[1]).toMatchObject({ subject: "Updated: Team" });
      // Guests' programs ignore a version that isn't newer.
      expect(sequenceOf(mails[1]?.calendar.ics)).toBe(4);
      expect(server.text("personal", "team.ics")).toContain("COUNT=4");

      // A new guest is invited, the ones there before get an update.
      await provider.updateEvent(
        events[0]!,
        { guests: [{ address: ANNA }, { address: "ben@example.net" }] },
        "all",
        { notify: true },
      );
      expect(
        mails.slice(2).map((mail) => [mail.subject, mail.to[0]?.address]),
      ).toEqual([
        ["Updated: Team", ANNA],
        ["Invitation: Team", "ben@example.net"],
      ]);
    });

    it("that can't be sent leave the change alone, and can be sent again", async () => {
      let fails = true;
      const { provider, mails, events, server } = await start(() => fails);
      const unsent: UnsentMail[] = [];
      const options = {
        notify: true,
        onUnsent: (missing: UnsentMail) => {
          unsent.push(missing);
        },
      };
      const change = await provider.updateEvent(
        events[0]!,
        { title: "Team sync" },
        "all",
        options,
      );
      expect(server.text("personal", "team.ics")).toContain("Team sync");
      expect(unsent).toHaveLength(1);
      await expect(unsent[0]!.resend()).rejects.toThrow("said no");
      fails = false;
      await unsent[0]!.resend();
      expect(mails.map((mail) => mail.subject)).toEqual(["Updated: Team sync"]);

      // Undoing, deleting and creating don't depend on it either.
      fails = true;
      await change.undo(options);
      expect(server.text("personal", "team.ics")).toContain("SUMMARY:Team\r");
      await provider.deleteEvent(events[0]!, "all", options);
      expect(server.files("personal")).toEqual({});
      await provider.createEvent(
        { ...draft, guests: [{ address: ANNA }] },
        options,
      );
      expect(Object.keys(server.files("personal"))).toHaveLength(1);
      expect(unsent).toHaveLength(4);
    });
  });

  it("shows and answers an invitation to one occurrence of someone else's series", async () => {
    let fails = true;
    const { provider, server, mails } = await setup(
      {},
      { mailFails: () => fails },
    );
    await provider.listCalendars();
    const invitation = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:board-1",
      "RECURRENCE-ID:20261013T070000Z",
      "DTSTAMP:20261001T000000Z",
      "DTSTART:20261014T100000Z",
      "DTEND:20261014T110000Z",
      "SUMMARY:Board",
      "ORGANIZER;CN=Anna:mailto:anna@example.org",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.com",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const found = await provider.findInvitation(
      "board-1",
      undefined,
      invitation,
    );
    expect(found).toMatchObject({
      title: "Board",
      start: { dateTime: "2026-10-14T10:00:00.000Z" },
      recurring: false,
      myResponse: "needsAction",
    });
    const unsent: UnsentMail[] = [];
    const answered = await provider.respond(
      { ...found!, calendarId: PERSONAL },
      "accepted",
      { onUnsent: (missing) => unsent.push(missing) },
    );
    // Saved, although the organizer couldn't be told yet.
    expect(answered.myResponse).toBe("accepted");
    expect(server.text("personal", "board-1.ics")).toContain(
      "PARTSTAT=ACCEPTED",
    );
    expect(unsent).toHaveLength(1);
    fails = false;
    await unsent[0]!.resend();
    expect(mails[0]?.calendar.ics).toContain("RECURRENCE-ID:20261013T070000Z");

    const [listed] = await provider.listEvents([PERSONAL], OCTOBER);
    expect(listed).toMatchObject({ title: "Board", myResponse: "accepted" });
    expect(await provider.respond(listed!, "declined")).toMatchObject({
      myResponse: "declined",
    });
  });

  describe("guests' answer mails", () => {
    /** A series of the user's with two guests, at version 2. */
    const series = icsEvent({
      uid: "team",
      start: "20261005T070000Z",
      end: "20261005T073000Z",
      summary: "Team",
      extra: [
        "RRULE:FREQ=WEEKLY;COUNT=4",
        "SEQUENCE:2",
        "ORGANIZER:mailto:me@example.com",
        "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:anna@example.org",
        "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.org",
      ],
    });
    const reply = (options: {
      readonly from?: string;
      readonly status: string;
      readonly at?: string;
      readonly sequence?: number;
      readonly occurrence?: string;
    }) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "METHOD:REPLY",
        "BEGIN:VEVENT",
        "UID:team",
        `DTSTAMP:${options.at ?? "20261002T100000Z"}`,
        `SEQUENCE:${String(options.sequence ?? 2)}`,
        ...(options.occurrence ? [`RECURRENCE-ID:${options.occurrence}`] : []),
        "ORGANIZER:mailto:me@example.com",
        `ATTENDEE;PARTSTAT=${options.status}:mailto:${options.from ?? "anna@example.org"}`,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
    const start = async () => {
      const { provider, server } = await setup({
        objects: { personal: { "team.ics": series } },
      });
      await provider.listCalendars();
      /** Anna's answer to each occurrence. */
      const answers = async () =>
        (await provider.listEvents([PERSONAL], OCTOBER)).map(
          (event) =>
            event.attendees.find(
              ({ address }) => address.address === "anna@example.org",
            )?.response,
        );
      return { provider, server, answers };
    };
    const ANNA = "anna@example.org";

    it("count only for the guest who sent them", async () => {
      const { provider, server, answers } = await start();
      const forged = reply({ status: "DECLINED" });
      expect(
        await provider.applyReply(forged, "bob@example.org"),
      ).toBeUndefined();
      expect(server.text("personal", "team.ics")).toBe(series);
      expect(await provider.applyReply(forged, ANNA)).toBeDefined();
      expect(new Set(await answers())).toEqual(new Set(["declined"]));
      expect(server.text("personal", "team.ics")).toContain(
        "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bob@example.org",
      );
    });

    it("count only for the occurrence they name", async () => {
      const { provider, answers } = await start();
      await provider.applyReply(reply({ status: "ACCEPTED" }), ANNA);
      await provider.applyReply(
        reply({
          status: "DECLINED",
          at: "20261003T100000Z",
          occurrence: "20261012T070000Z",
        }),
        ANNA,
      );
      expect(await answers()).toEqual([
        "accepted",
        "declined",
        "accepted",
        "accepted",
      ]);
      // One the series doesn't have changes nothing.
      expect(
        await provider.applyReply(
          reply({ status: "DECLINED", occurrence: "20261013T070000Z" }),
          ANNA,
        ),
      ).toBeUndefined();
    });

    it("don't bring back an earlier answer", async () => {
      const { provider, server, answers } = await start();
      const first = reply({ status: "ACCEPTED" });
      const second = reply({ status: "DECLINED", at: "20261003T100000Z" });
      await provider.applyReply(first, ANNA);
      await provider.applyReply(second, ANNA);
      const text = server.text("personal", "team.ics");
      // Opening the first mail again, then the second.
      expect(await provider.applyReply(first, ANNA)).toBeUndefined();
      expect(await provider.applyReply(second, ANNA)).toBeDefined();
      expect(server.text("personal", "team.ics")).toBe(text);
      expect(new Set(await answers())).toEqual(new Set(["declined"]));
      // One to an earlier version counts: the guests may not know of the new one.
      await provider.applyReply(
        reply({ status: "ACCEPTED", at: "20261004T100000Z", sequence: 1 }),
        ANNA,
      );
      expect(new Set(await answers())).toEqual(new Set(["accepted"]));
    });
  });
});
