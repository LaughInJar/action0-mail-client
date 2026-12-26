import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  MailServerError,
  type MailServerDiscovery,
} from "../accounts/mailServer";
import { fakeDavServer, icsEvent } from "../test/davServer";
import { fakeImapBridge, imapMessage } from "../test/imapBridge";
import { renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 20_000 });

const GMX: MailServerDiscovery = {
  source: "ispdb",
  providerName: "GMX",
  settings: {
    imap: { host: "imap.gmx.net", port: 993, security: "tls" },
    smtp: { host: "mail.gmx.net", port: 465, security: "tls" },
    username: "me@gmx.at",
  },
};

const WEEK = "#/calendar/week/2026-10-19";

const lunch = icsEvent({
  uid: "lunch",
  start: "20261020T100000Z",
  end: "20261020T110000Z",
  summary: "Team lunch",
});

const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
const dialog = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });

type User = ReturnType<typeof renderApp>["user"];

/** Adds the GMX account through the wizard, up to its calendar step. */
async function addAccount(user: User) {
  await screen.findByRole("heading", {
    level: 1,
    name: "Welcome to the demo",
  });
  await user.click(screen.getByText("Accounts"));
  await user.click(screen.getByRole("button", { name: "Add account" }));
  await fillIn(user, await dialog("Add account"));
}

/** Goes through the wizard: a mail server account at GMX. */
async function fillIn(user: User, wizard: HTMLElement) {
  await user.click(
    within(wizard).getByRole("button", { name: /^Other mail server/ }),
  );
  await user.type(screen.getByLabelText("Email address"), "me@gmx.at");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.type(await screen.findByLabelText("Password"), "app-password");
  await user.click(screen.getByRole("button", { name: "Connect" }));
}

function openWeek() {
  act(() => {
    window.location.hash = WEEK;
  });
}

describe("calendars of mail server accounts", () => {
  it("are found while the account is added, and shown when wanted", async () => {
    const dav = fakeDavServer({
      objects: { personal: { "lunch.ics": lunch } },
    });
    const imap = fakeImapBridge({ discovery: GMX });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    expect(
      await screen.findByText(
        "This account’s calendar server seems to be dav.example.com. Show its calendars and contacts in action0 too? action0 then signs in there with the mail password.",
      ),
    ).toBeInTheDocument();
    // The mail password went nowhere yet.
    expect(dav.connected).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Show them" }));
    expect(
      await toastText("Calendars of me@gmx.at are shown"),
    ).toBeInTheDocument();
    expect(dav.connected).toEqual([
      {
        key: "imap:me@gmx.at",
        url: "https://dav.example.com/",
        login: { sameAsMail: true },
      },
    ]);

    openWeek();
    expect(
      await screen.findByRole("button", { name: /^Team lunch/ }),
    ).toBeInTheDocument();
  });

  it("can be set up later from the calendar", async () => {
    const dav = fakeDavServer({
      objects: { personal: { "lunch.ics": lunch } },
    });
    const imap = fakeImapBridge({ discovery: GMX });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await screen.findByRole("button", { name: "Show them" });
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await toastText("Connected me@gmx.at");
    expect(dav.connected).toEqual([]);

    openWeek();
    const section = await screen.findByRole("region", { name: "me@gmx.at" });
    await user.click(
      within(section).getByRole("button", { name: "Set up calendar" }),
    );
    const setup = await dialog("Calendars of me@gmx.at");
    expect(
      await within(setup).findByText("Found: dav.example.com."),
    ).toBeInTheDocument();
    await user.click(within(setup).getByRole("button", { name: "Connect" }));
    expect(
      await toastText("Calendars of me@gmx.at are shown"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /^Team lunch/ }),
    ).toBeInTheDocument();
  });

  it("are offered over the Inbox, for the very first account too", async () => {
    const dav = fakeDavServer();
    const imap = fakeImapBridge({
      discovery: GMX,
      messages: [imapMessage("m1", "f:INBOX", { subject: "First mail" })],
    });
    const { user } = renderApp({
      imap: imap.bridge,
      caldav: dav.bridge,
      signedIn: false,
    });
    await fillIn(
      user,
      await screen.findByRole("region", { name: "Add account" }),
    );
    // Connected, whatever comes of the calendars.
    await toastText("Connected me@gmx.at");
    const step = await dialog("me@gmx.at");
    expect(
      await screen.findByRole("option", { name: /First mail/, hidden: true }),
    ).toBeInTheDocument();
    await user.click(
      await within(step).findByRole("button", { name: "Show them" }),
    );
    await toastText("Calendars of me@gmx.at are shown");
    expect(
      screen.queryByRole("dialog", { name: "me@gmx.at" }),
    ).not.toBeInTheDocument();
  });

  it("are forgotten again when the question was closed while it connected", async () => {
    const dav = fakeDavServer();
    const imap = fakeImapBridge({ discovery: GMX });
    let go: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      go = resolve;
    });
    const remove = vi.fn(dav.bridge.remove);
    const { user } = renderApp({
      imap: imap.bridge,
      caldav: {
        ...dav.bridge,
        connect: async (setup) => {
          await waiting;
          return dav.bridge.connect(setup);
        },
        remove,
      },
    });
    await addAccount(user);
    await user.click(await screen.findByRole("button", { name: "Show them" }));
    await user.click(screen.getByRole("button", { name: "Not now" }));
    expect(
      screen.queryByRole("dialog", { name: "me@gmx.at" }),
    ).not.toBeInTheDocument();
    go();
    await waitFor(() => {
      expect(remove).toHaveBeenCalledWith("imap:me@gmx.at");
    });
  });

  it("skip the question when no server is found", async () => {
    const dav = fakeDavServer({ found: null });
    const imap = fakeImapBridge({ discovery: GMX });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await toastText("Connected me@gmx.at");
    expect(dav.connected).toEqual([]);
  });

  it("ask before the password goes to another domain, and say what went wrong", async () => {
    const dav = fakeDavServer({
      connectFailures: [
        new MailServerError("elsewhere", "", {
          server: "caldav",
          host: "dav.provider.net",
        }),
        new MailServerError("elsewhere", "", {
          server: "caldav",
          host: "dav.provider.net",
        }),
        new MailServerError("unreachable", "", { server: "caldav" }),
      ],
    });
    const imap = fakeImapBridge({ discovery: GMX });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await user.click(await screen.findByRole("button", { name: "Show them" }));
    expect(
      await screen.findByRole("heading", {
        name: "Sign in at dav.provider.net too?",
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dav.connected).toHaveLength(1);

    await user.click(await screen.findByRole("button", { name: "Show them" }));
    await user.click(
      await screen.findByRole("button", { name: "Sign in there" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "dav.example.com couldn’t be reached.",
    );
    expect(dav.connected.at(-1)).toMatchObject({ hosts: ["dav.provider.net"] });
    await user.click(screen.getByRole("button", { name: "Not now" }));
    await toastText("Connected me@gmx.at");
  });

  it("answer invitation mails, adding the event and replying by mail", async () => {
    const invitation = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:review-1",
      "DTSTAMP:20261001T000000Z",
      "DTSTART:20261021T100000Z",
      "DTEND:20261021T110000Z",
      "SUMMARY:Design review",
      "ORGANIZER;CN=Anna Berger:mailto:anna@example.org",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@gmx.at",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const dav = fakeDavServer();
    const imap = fakeImapBridge({
      discovery: GMX,
      messages: [
        imapMessage("inv", "f:INBOX", {
          subject: "Invitation: Design review",
          to: [{ address: "me@gmx.at" }],
          calendar: invitation,
        }),
      ],
    });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await user.click(await screen.findByRole("button", { name: "Show them" }));
    await user.click(
      await screen.findByRole("option", { name: /Invitation: Design review/ }),
    );
    const bar = await screen.findByRole("region", { name: "Invitation" });
    expect(
      await within(bar).findByText(
        "Not in your calendar yet: answering adds it to “Personal”.",
      ),
    ).toBeInTheDocument();
    await user.click(within(bar).getByRole("button", { name: "Yes" }));
    expect(await toastText("Accepted “Design review”")).toBeInTheDocument();
    await waitFor(() => {
      expect(dav.text("personal", "review-1.ics")).toContain(
        "PARTSTAT=ACCEPTED",
      );
    });
    await waitFor(() => {
      expect(imap.sent).toHaveLength(1);
    });
    expect(imap.sent[0]?.envelope).toEqual({
      from: "me@gmx.at",
      to: ["anna@example.org"],
    });
    expect(imap.sent[0]?.raw).toContain("text/calendar; method=REPLY");
    await waitFor(() => {
      expect(
        within(bar).getByRole("button", { name: "Yes", pressed: true }),
      ).toBeInTheDocument();
    });
  });
});

describe("guests' answer mails", () => {
  it("are taken into the event one by one, each only for its sender", async () => {
    const GUESTS = ["anna@example.org", "bob@example.org", "eve@example.org"];
    const answer = (from: string, about = from) =>
      imapMessage(from, "f:INBOX", {
        subject: `Answer of ${from}`,
        from: { address: from },
        calendar: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "METHOD:REPLY",
          "BEGIN:VEVENT",
          "UID:plan",
          "DTSTAMP:20261002T100000Z",
          "ORGANIZER:mailto:me@gmx.at",
          `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${about}`,
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n"),
      });
    const dav = fakeDavServer({
      objects: {
        personal: {
          "plan.ics": icsEvent({
            uid: "plan",
            start: "20261020T100000Z",
            end: "20261020T110000Z",
            summary: "Plan",
            extra: [
              "ORGANIZER:mailto:me@gmx.at",
              ...GUESTS.map(
                (guest) =>
                  `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${guest}`,
              ),
            ],
          }),
        },
      },
    });
    const imap = fakeImapBridge({
      discovery: GMX,
      messages: [
        answer("anna@example.org"),
        answer("bob@example.org"),
        // Someone else answering for Eve.
        answer("mallory@example.net", "eve@example.org"),
      ],
    });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await user.click(await screen.findByRole("button", { name: "Show them" }));
    const open = async (name: string) => {
      await user.click(
        await screen.findByRole("option", {
          name: new RegExp(`Answer of ${name}`),
        }),
      );
      await screen.findByRole("heading", {
        level: 1,
        name: `Answer of ${name}`,
      });
      return screen.findByRole("region", { name: "Invitation" });
    };
    const applied = /The guest’s answer is now in your event\./;
    for (const guest of ["anna@example.org", "bob@example.org"])
      expect(
        await within(await open(guest)).findByText(applied),
      ).toBeInTheDocument();
    const bar = await open("mallory@example.net");
    await waitFor(() => {
      expect(bar).toHaveTextContent("An answer to an invitation.");
    });
    expect(within(bar).queryByText(applied)).not.toBeInTheDocument();
    const statusOf = (guest: string) =>
      (dav.text("personal", "plan.ics") ?? "")
        .replace(/\r?\n /g, "")
        .split(/\r?\n/)
        .find((line) => line.endsWith(`mailto:${guest}`));
    expect(GUESTS.map((guest) => statusOf(guest))).toEqual([
      expect.stringContaining("PARTSTAT=ACCEPTED"),
      expect.stringContaining("PARTSTAT=ACCEPTED"),
      expect.stringContaining("PARTSTAT=NEEDS-ACTION"),
    ]);
  });
});

describe("contacts on the calendar server", () => {
  it("suggest addresses, then people from recent mail", async () => {
    const dav = fakeDavServer({
      objects: { personal: { "lunch.ics": lunch } },
      addressBooks: {
        contacts: {
          "annika.vcf": [
            "BEGIN:VCARD",
            "VERSION:4.0",
            "FN:Annika Bauer",
            "EMAIL:annika@example.net",
            "END:VCARD",
          ].join("\r\n"),
        },
      },
    });
    const imap = fakeImapBridge({
      discovery: GMX,
      messages: [
        imapMessage("m1", "f:INBOX", {
          from: { name: "Anna Berger", address: "anna@example.org" },
        }),
      ],
    });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    expect(
      await screen.findByText(
        /^This account’s calendar server seems to be dav\.example\.com\./,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show them" }));
    await toastText("Calendars of me@gmx.at are shown");
    await user.keyboard("c");
    const compose = await dialog("New message");
    await user.type(within(compose).getByLabelText("To"), "ann");
    const list = await within(compose).findByRole("listbox", {
      name: "Suggestions",
    });
    await waitFor(() => {
      expect(
        within(list)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual([
        expect.stringContaining("Annika Bauer") as unknown,
        expect.stringContaining("Anna Berger") as unknown,
      ]);
    });
  });
});

describe("CardDAV contacts in the contacts", () => {
  it("renames a category by rewriting the cards that have it", async () => {
    const card = (name: string, address: string) =>
      [
        "BEGIN:VCARD",
        "VERSION:3.0",
        `FN:${name}`,
        `EMAIL:${address}`,
        "CATEGORIES:Climbing,Friends",
        "X-CUSTOM:kept",
        "END:VCARD",
      ].join("\r\n");
    const dav = fakeDavServer({
      objects: { personal: { "lunch.ics": lunch } },
      addressBooks: {
        contacts: {
          "annika.vcf": card("Annika Bauer", "annika@example.net"),
          "bernd.vcf": card("Bernd Gruber", "bernd@example.net"),
        },
      },
    });
    const imap = fakeImapBridge({ discovery: GMX });
    const { user } = renderApp({ imap: imap.bridge, caldav: dav.bridge });
    await addAccount(user);
    await user.click(await screen.findByRole("button", { name: "Show them" }));
    await toastText("Calendars of me@gmx.at are shown");
    await user.keyboard("gp");
    const section = await screen.findByRole("region", { name: "me@gmx.at" });
    await user.click(
      await within(section).findByRole("button", { name: /^Climbing2/ }),
    );
    await user.click(
      within(section).getByRole("button", { name: "More for Climbing" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
    const edit = await dialog("Edit group");
    const name = within(edit).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Bouldering");
    await user.click(within(edit).getByRole("button", { name: "Save" }));
    await toastText("Saved the group Bouldering");
    expect(dav.cardText("contacts", "annika.vcf")).toMatch(
      /CATEGORIES:Bouldering,Friends/,
    );
    expect(dav.cardText("contacts", "bernd.vcf")).toMatch(/X-CUSTOM:kept/);
    expect(
      await within(section).findByRole("button", { name: /^Bouldering2/ }),
    ).toBeInTheDocument();
  });
});

describe("calendar-only servers", () => {
  it("are added with their own login, shown, and removed", async () => {
    const dav = fakeDavServer({
      objects: { personal: { "lunch.ics": lunch } },
    });
    const { user } = renderApp({ caldav: dav.bridge, hash: WEEK });
    await user.click(
      await screen.findByRole("button", { name: /Add calendar server/ }),
    );
    const setup = await dialog("Add calendar server");
    await user.type(within(setup).getByLabelText("Name"), "Home");
    await user.type(
      within(setup).getByLabelText("Server address"),
      "dav.example.com",
    );
    await user.type(within(setup).getByLabelText("User name"), "me");
    await user.type(within(setup).getByLabelText("Password"), "wrong");
    await user.click(within(setup).getByRole("button", { name: "Connect" }));
    expect(await within(setup).findByRole("alert")).toHaveTextContent(
      "The server refused the login.",
    );
    expect(dav.connected[0]).toMatchObject({
      label: "Home",
      url: "https://dav.example.com",
      login: { username: "me", password: "wrong" },
    });
    await user.clear(within(setup).getByLabelText("Password"));
    await user.type(within(setup).getByLabelText("Password"), "secret");
    await user.click(within(setup).getByRole("button", { name: "Connect" }));
    expect(await toastText("Calendars of Home are shown")).toBeInTheDocument();
    const section = await screen.findByRole("region", { name: "Home" });
    expect(
      within(section).getByText("Calendar server (CalDAV)"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /^Team lunch/ }),
    ).toBeInTheDocument();

    await user.click(
      within(section).getByRole("button", {
        name: "Calendar server of Home",
      }),
    );
    const edit = await dialog("Calendar server: Home");
    await user.click(within(edit).getByRole("button", { name: "Remove" }));
    const question = await screen.findByRole("alertdialog", {
      name: "Remove Home?",
    });
    await user.click(within(question).getByRole("button", { name: "Remove" }));
    expect(await toastText("Removed Home")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "Home" }),
      ).not.toBeInTheDocument();
    });
  });

  it("go without encryption only after a warning", async () => {
    const dav = fakeDavServer();
    const { user } = renderApp({ caldav: dav.bridge, hash: WEEK });
    await user.click(
      await screen.findByRole("button", { name: /Add calendar server/ }),
    );
    const setup = await dialog("Add calendar server");
    await user.type(within(setup).getByLabelText("Name"), "Home");
    await user.type(
      within(setup).getByLabelText("Server address"),
      "http://nas.local:5232",
    );
    await user.type(within(setup).getByLabelText("User name"), "me");
    await user.type(within(setup).getByLabelText("Password"), "secret");
    await user.click(within(setup).getByRole("button", { name: "Connect" }));
    const warning = await dialog("Connect without encryption?");
    expect(warning).toHaveTextContent("nas.local:5232");
    await user.click(within(warning).getByRole("button", { name: "Cancel" }));
    expect(dav.connected).toEqual([]);
    // What was typed is still there.
    const again = await dialog("Add calendar server");
    await user.click(within(again).getByRole("button", { name: "Connect" }));
    await user.click(
      await screen.findByRole("button", { name: "Connect without encryption" }),
    );
    expect(await toastText("Calendars of Home are shown")).toBeInTheDocument();
    expect(dav.connected).toEqual([
      expect.objectContaining({
        url: "http://nas.local:5232",
        insecure: true,
      }) as unknown,
    ]);
  });

  it("are for the apps only", async () => {
    renderApp({ hash: WEEK });
    const add = await screen.findByRole("button", {
      name: /Add calendar server/,
    });
    expect(add).toBeDisabled();
    expect(
      screen.getByText(
        "Calendar servers (CalDAV) work in the desktop and Android apps.",
      ),
    ).toBeInTheDocument();
  });
});
