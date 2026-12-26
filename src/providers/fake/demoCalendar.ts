import { asCalendarId } from "../../core/calendar";
import type { EmailAddress } from "../../core/model";
import { OUTLOOK_CATEGORY_COLORS } from "../microsoft/folders";
import { INVOICE_PDF, LOGO_SVG } from "./demoFiles";
import { WORK_EMAIL } from "./demoWork";
import type { FakeCalendarData } from "./FakeCalendarProvider";

/** UID of the invitation the demo inbox has a mail for. */
export const DEMO_INVITATION_UID = "design-review@demo.example";

/** Calendar ids of the demo account. */
export const DEMO_CALENDAR = {
  work: asCalendarId("work"),
  personal: asCalendarId("personal"),
  holidays: asCalendarId("holidays"),
} as const;

const ME: EmailAddress = { name: "Demo User", address: "demo@example.com" };
const ANNA: EmailAddress = {
  name: "Anna Berger",
  address: "anna.berger@example.org",
};
const JONAS: EmailAddress = {
  name: "Jonas Gruber",
  address: "jonas.gruber@example.org",
};
const MIA: EmailAddress = {
  name: "Mia Steiner",
  address: "mia.steiner@example.com",
};

/** A sample file. */
function file(name: string, mimeType: string, text: string) {
  const content = new Blob([text], { type: mimeType });
  return { id: name, name, mimeType, size: content.size, content };
}

/** The demo account's calendars, with events around `now`. */
export function createDemoCalendar(now = Date.now()): FakeCalendarData {
  const { work, personal, holidays } = DEMO_CALENDAR;
  return {
    me: ME,
    now,
    calendars: [
      {
        id: work,
        name: "Work",
        color: "#039be5",
        primary: true,
        shownByDefault: true,
        readOnly: false,
        videoCall: "googleMeet",
        defaultReminders: [10],
      },
      {
        id: personal,
        name: "Personal",
        color: "#33b679",
        primary: false,
        shownByDefault: true,
        readOnly: false,
        defaultReminders: [30],
      },
      {
        id: holidays,
        name: "Holidays",
        color: "#f4511e",
        primary: false,
        shownByDefault: true,
        readOnly: true,
      },
    ],
    events: [
      {
        key: "standup",
        calendarId: work,
        title: "Stand-up",
        weekdays: [1, 2, 3, 4, 5],
        start: "09:30",
        end: "09:45",
        meetingUrl: "https://meet.example/standup",
        organizer: ME,
        attendees: [ANNA, JONAS, MIA],
        reminders: [5],
      },
      {
        key: "team",
        calendarId: work,
        title: "Team meeting",
        weekdays: [2],
        start: "14:00",
        end: "15:00",
        location: "Meeting room 1",
        organizer: ANNA,
        attendees: [JONAS, MIA],
        invited: "accepted",
        description: "Weekly status, then one topic in depth.",
        reminders: [10],
      },
      {
        key: "design-review",
        calendarId: work,
        title: "Design review",
        day: 3,
        start: "11:00",
        end: "12:00",
        location: "Meeting room 2",
        organizer: ANNA,
        attendees: [JONAS],
        invited: "needsAction",
        description: "Let's go through the new logo and the website drafts.",
        uid: DEMO_INVITATION_UID,
        reminders: [10],
        attachments: [
          file("Logo.svg", "image/svg+xml", LOGO_SVG),
          file("Drafts.pdf", "application/pdf", INVOICE_PDF),
        ],
      },
      {
        key: "one-on-one",
        calendarId: work,
        title: "1:1 with Mia",
        day: 3,
        start: "11:30",
        end: "12:00",
        organizer: MIA,
        invited: "accepted",
      },
      {
        key: "planning",
        calendarId: work,
        title: "Quarterly planning",
        day: 7,
        start: "10:00",
        end: "11:30",
        organizer: JONAS,
        attendees: [ANNA, MIA],
        invited: "needsAction",
        meetingUrl: "https://meet.example/planning",
        reminders: [15],
      },
      {
        key: "conference",
        calendarId: work,
        title: "Web conference in Vienna",
        day: 9,
        days: 3,
        location: "Austria Center Vienna",
        reminders: [900],
        showAs: "free",
      },
      {
        key: "lunch",
        calendarId: personal,
        title: "Lunch with Sophie",
        day: 2,
        start: "12:30",
        end: "13:30",
        location: "Café Central",
        reminders: [30],
        colorIds: ["5"],
      },
      {
        key: "gym",
        calendarId: personal,
        title: "Gym",
        weekdays: [1, 4],
        start: "18:00",
        end: "19:00",
        showAs: "free",
      },
      {
        key: "holiday",
        calendarId: holidays,
        title: "Public holiday",
        day: 4,
      },
    ],
  };
}

const LENA: EmailAddress = {
  name: "Lena Hofer",
  address: "lena.hofer@work.example",
};

const outlookCategory = (name: string, preset: number) => {
  const color = OUTLOOK_CATEGORY_COLORS[preset]?.background;
  return { id: name, name, ...(color ? { color } : {}) };
};

/** The work demo account's calendar: Outlook-like, coloured by categories. */
export function createWorkDemoCalendar(now = Date.now()): FakeCalendarData {
  const calendar = asCalendarId("work-calendar");
  return {
    me: { name: "Demo User", address: WORK_EMAIL },
    now,
    colors: {
      several: true,
      colors: [
        outlookCategory("Follow up", 1),
        outlookCategory("Important", 0),
        outlookCategory("Team", 7),
      ],
    },
    showAsOptions: ["busy", "free", "tentative", "away", "elsewhere"],
    calendars: [
      {
        id: calendar,
        name: "Calendar",
        color: "#4f8ad9",
        primary: true,
        shownByDefault: true,
        readOnly: false,
        videoCall: "teams",
        defaultReminders: [15],
      },
    ],
    events: [
      {
        key: "sync",
        calendarId: calendar,
        title: "Project sync",
        weekdays: [1],
        start: "13:00",
        end: "13:45",
        organizer: LENA,
        invited: "accepted",
        reminders: [15],
        colorIds: ["Team"],
      },
      {
        key: "offer",
        calendarId: calendar,
        title: "Offer for the website",
        day: 1,
        start: "10:00",
        end: "11:00",
        colorIds: ["Important", "Follow up"],
        attachments: [file("Offer.pdf", "application/pdf", INVOICE_PDF)],
      },
      {
        key: "client-call",
        calendarId: calendar,
        title: "Client call",
        day: 2,
        start: "15:00",
        end: "15:30",
        showAs: "tentative",
      },
      {
        key: "home-office",
        calendarId: calendar,
        title: "Home office",
        day: 4,
        showAs: "elsewhere",
      },
    ],
  };
}
