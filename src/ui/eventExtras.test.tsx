import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  createDemoCalendar,
  DEMO_INVITATION_UID,
} from "../providers/fake/demoCalendar";
import { FakeCalendarProvider } from "../providers/fake/FakeCalendarProvider";
import { createWorkDemoData } from "../providers/fake/demoWork";
import { DEMO_WORK_ACCOUNT } from "../providers/fake/module";
import { demoHash, renderApp, TEST_NOW } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

/** The demo calendars' week. */
const WEEK = "#/calendar/week/2026-10-15";

type Rendered = ReturnType<typeof renderApp>;

const toastText = (text: string | RegExp) =>
  screen.findByText(text, { selector: "div[aria-live] span" });
/** The calendar and its editor load on first use, which can take a while. */
const LOADING = { timeout: 5000 };
const chip = (name: RegExp) => screen.findByRole("button", { name }, LOADING);
const details = (name: string) => screen.findByRole("article", { name });
const editor = (name: string) => screen.findByRole("region", { name }, LOADING);
const menu = (name: string) => screen.findByRole("menu", { name });
const item = (scope: HTMLElement, name: string) =>
  within(scope).getByRole("menuitem", { name });
const choice = (scope: HTMLElement, name: string) =>
  within(scope).getByRole("menuitemradio", { name });
const rightClick = (user: Rendered["user"], element: HTMLElement) =>
  user.pointer({ keys: "[MouseRight]", target: element });
const calendarOf = ({ services }: Rendered, account = 0) =>
  services.registry.list()[account]?.calendar as FakeCalendarProvider;
const colorOf = (element: HTMLElement) =>
  element.style.getPropertyValue("--event-color");
const textFile = (name = "Agenda.txt", text = "hello") =>
  new File([text], name, { type: "text/plain" });

/** Drops files onto an element, as the browser reports it. */
function drop(target: Element, files: readonly File[]) {
  const dataTransfer = { types: ["Files"], files, dropEffect: "none" };
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  return () => fireEvent.drop(target, { dataTransfer });
}

/** Chooses files with the editor's file picker. */
async function pick(user: Rendered["user"], form: HTMLElement, file: File) {
  const input = form.querySelector<HTMLInputElement>("input[type=file]");
  if (!input) throw new Error("No file picker");
  await user.upload(input, file);
}

describe("an event's colour", () => {
  it("shows instead of its calendar's, and changes from the menu, with undo", async () => {
    const app = renderApp({ hash: WEEK });
    const { user } = app;
    // Banana, and the calendar's own.
    expect(colorOf(await chip(/^Lunch with Sophie/))).toBe("#f6bf26");
    expect(colorOf(await chip(/^Design review/))).toBe("#039be5");

    await rightClick(user, await chip(/^Lunch with Sophie/));
    await user.click(item(await menu("Lunch with Sophie"), "Colour…"));
    const colours = await menu("Colour");
    expect(choice(colours, "Banana")).toHaveAttribute("aria-checked", "true");
    await user.click(choice(colours, "Calendar’s colour"));
    expect(await toastText("Saved “Lunch with Sophie”")).toBeInTheDocument();
    await waitFor(async () => {
      expect(colorOf(await chip(/^Lunch with Sophie/))).toBe("#33b679");
    });
    await user.keyboard("z");
    await waitFor(async () => {
      expect(colorOf(await chip(/^Lunch with Sophie/))).toBe("#f6bf26");
    });
  });

  it("of a series asks which events, but neither for the following ones nor the guests", async () => {
    const app = renderApp({ hash: WEEK });
    const { user } = app;
    const [standup] = await screen.findAllByRole("button", {
      name: /^Stand-up/,
    });
    await rightClick(user, standup!);
    await user.click(item(await menu("Stand-up"), "Colour…"));
    await user.click(choice(await menu("Colour"), "Tomato"));
    const scope = await screen.findByRole("alertdialog", {
      name: "Change a repeating event",
    });
    expect(
      within(scope)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).not.toContain("This and following");
    await user.click(within(scope).getByRole("button", { name: "All events" }));
    expect(await toastText("Saved “Stand-up”")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("button", { name: /^Stand-up/ })
          .every((element) => colorOf(element) === "#d50000"),
      ).toBe(true);
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(calendarOf(app).writes).toEqual([
      { kind: "update", scope: "all", notify: false },
    ]);
  });

  it("can be chosen for a new event", async () => {
    const { user } = renderApp({ hash: WEEK });
    await chip(/^Design review/);
    await user.keyboard("c");
    const form = await editor("New event");
    await user.keyboard("Dentist");
    expect(
      within(form).getByRole("radio", { name: "Calendar’s colour" }),
    ).toBeChecked();
    await user.click(within(form).getByRole("radio", { name: "Grape" }));
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(async () => {
      expect(colorOf(await chip(/^Dentist/))).toBe("#8e24aa");
    });
  });
});

describe("Outlook's categories on events", () => {
  it("colour the event by the first one, and are listed in its details", async () => {
    const { user } = renderApp({ hash: WEEK, workAccount: true });
    const offer = await chip(/^Offer for the website/);
    const sync = await chip(/^Project sync/);
    await waitFor(() => {
      expect(colorOf(offer)).not.toBe("#4f8ad9");
      expect(colorOf(sync)).not.toBe("#4f8ad9");
    });
    expect(colorOf(offer)).not.toBe(colorOf(sync));
    await user.click(offer);
    const list = within(await details("Offer for the website")).getByRole(
      "list",
      { name: "Categories" },
    );
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((entry) => entry.textContent)
        .sort(),
    ).toEqual(["Follow up", "Important"]);
  });

  it("apply when the menu closes, and Esc leaves them", async () => {
    const app = renderApp({ hash: WEEK, workAccount: true });
    const { user } = app;
    const open = async () => {
      await rightClick(user, await chip(/^Client call/));
      await user.click(item(await menu("Client call"), "Categories…"));
      return await menu("Categories");
    };
    const check = (scope: HTMLElement, name: string) =>
      user.click(within(scope).getByRole("menuitemcheckbox", { name }));

    await check(await open(), "Team");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
    expect(calendarOf(app, 1).writes).toEqual([]);

    const categories = await open();
    await check(categories, "Team");
    await check(categories, "Important");
    await user.click(item(categories, "Apply"));
    expect(await toastText("Saved “Client call”")).toBeInTheDocument();
    await user.click(await chip(/^Client call/));
    const list = within(await details("Client call")).getByRole("list", {
      name: "Categories",
    });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(calendarOf(app, 1).writes).toHaveLength(1);
  });
});

describe("categories changed in Mail", () => {
  it("are asked for again when the calendar shows the next time", async () => {
    // An account with categories; its calendar is asked for them once.
    const listColors = vi.spyOn(FakeCalendarProvider.prototype, "listColors");
    const { user } = renderApp({
      hash: WEEK,
      data: () => createWorkDemoData(TEST_NOW),
    });
    await chip(/^Lunch with Sophie/);
    await waitFor(() => {
      expect(listColors).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole("button", { name: "Mail" }));
    await user.click(
      await screen.findByRole("button", { name: /Manage folders/ }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: /Manage folders/,
    });
    await user.click(
      within(dialog).getByRole("button", { name: "New category" }),
    );
    const create = await screen.findByRole("dialog", { name: "New category" });
    await user.type(
      within(create).getByRole("textbox", { name: "Name" }),
      "Later",
    );
    await user.click(within(create).getByRole("button", { name: "Create" }));
    expect(await toastText("Created category “Later”")).toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(await screen.findByRole("button", { name: "Calendar" }));
    await waitFor(() => {
      expect(listColors).toHaveBeenCalledTimes(2);
    });
    listColors.mockRestore();
  });
});

describe("busy or free", () => {
  it("is part of the name, and changes from the menu", async () => {
    const { user } = renderApp({ hash: WEEK });
    const [gym] = await screen.findAllByRole("button", { name: /^Gym.*Free$/ });
    expect(gym).toBeDefined();
    await rightClick(user, await chip(/^Lunch with Sophie/));
    await user.click(item(await menu("Lunch with Sophie"), "Show as…"));
    const options = await menu("Show as");
    expect(choice(options, "Busy")).toHaveAttribute("aria-checked", "true");
    await user.click(choice(options, "Free"));
    expect(await chip(/^Lunch with Sophie.*Free$/)).toBeInTheDocument();
  });

  it("starts as free for all-day events, until it's chosen", async () => {
    const { user } = renderApp({ hash: WEEK });
    await chip(/^Design review/);
    await user.keyboard("c");
    const form = await editor("New event");
    const showAs = within(form).getByLabelText("Show as");
    const allDay = within(form).getByRole("checkbox", { name: "All day" });
    expect(showAs).toHaveDisplayValue("Busy");
    await user.click(allDay);
    expect(showAs).toHaveDisplayValue("Free");
    await user.click(allDay);
    expect(showAs).toHaveDisplayValue("Busy");
    await user.selectOptions(showAs, "Free");
    await user.click(allDay);
    await user.click(allDay);
    expect(showAs).toHaveDisplayValue("Free");
  });

  it("offers what Outlook knows, and keeps what Google doesn't out", async () => {
    const { user } = renderApp({ hash: WEEK, workAccount: true });
    await rightClick(user, await chip(/^Client call/));
    await user.click(item(await menu("Client call"), "Show as…"));
    const options = await menu("Show as");
    expect(
      within(options)
        .getAllByRole("menuitemradio")
        .map((entry) => entry.textContent),
    ).toEqual([
      "Busy",
      "Free",
      "Tentative",
      "Out of office",
      "Working elsewhere",
    ]);
    await user.keyboard("{Escape}");
    await rightClick(user, await chip(/^Design review/));
    await user.click(item(await menu("Design review"), "Show as…"));
    expect(
      within(await menu("Show as")).getAllByRole("menuitemradio"),
    ).toHaveLength(2);
  });

  it("doesn't count free events as clashes of an invitation", async () => {
    const demo = createDemoCalendar(TEST_NOW);
    const at = { calendarId: demo.calendars[0]!.id, day: 3, start: "11:00" };
    renderApp({
      hash: demoHash("inbox", "invite-design"),
      calendar: () => ({
        ...demo,
        events: [
          ...demo.events.filter(({ uid }) => uid === DEMO_INVITATION_UID),
          { ...at, key: "a", title: "Radio on", end: "12:00", showAs: "free" },
        ],
      }),
    });
    const bar = await screen.findByRole("region", { name: "Invitation" });
    await waitFor(() => {
      expect(bar).toHaveTextContent("Design review");
    });
    await waitFor(() => {
      expect(bar).toHaveTextContent(/Nothing else/);
    });
    expect(bar).not.toHaveTextContent("Radio on");
  });
});

describe("files of events", () => {
  it("are listed in the details and open like a mail's", async () => {
    const { user } = renderApp({ hash: WEEK });
    await user.click(await chip(/^Design review/));
    const files = within(await details("Design review")).getByRole("region", {
      name: "Attachments",
    });
    expect(
      await within(files).findByRole("button", { name: "Open Drafts.pdf" }),
    ).toBeInTheDocument();
    expect(
      within(files).getByRole("button", { name: "Download Logo.svg" }),
    ).toBeInTheDocument();
  });

  it("are attached and removed in the editor, and undone", async () => {
    const app = renderApp({ hash: WEEK });
    const { user } = app;
    await user.click(await chip(/^Lunch with Sophie/));
    await user.keyboard("e");
    const form = await editor("Edit event");
    await within(form).findByDisplayValue("Lunch with Sophie");
    await pick(user, form, textFile("Menu.txt"));
    await pick(user, form, textFile("Wrong.txt"));
    await user.click(
      within(form).getByRole("button", { name: "Remove Wrong.txt" }),
    );
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await toastText("Saved “Lunch with Sophie”")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Download Menu.txt" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Download Wrong.txt" }),
    ).not.toBeInTheDocument();
    await user.keyboard("z");
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Download Menu.txt" }),
      ).not.toBeInTheDocument();
    });
  });

  it("dropped anywhere go into the event being written, not into a new mail", async () => {
    const app = renderApp({ hash: WEEK });
    const { user, services } = app;
    await chip(/^Design review/);
    await user.keyboard("c");
    const form = await editor("New event");
    await user.keyboard("Workshop");
    const letGo = drop(await chip(/^Design review/), [textFile()]);
    expect(
      await screen.findByText("Drop files here to attach them to the event"),
    ).toBeInTheDocument();
    letGo();
    expect(await within(form).findByText("Agenda.txt")).toBeInTheDocument();
    expect(services.uiStore.getState().composer).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Save" }));
    expect(await toastText("Created “Workshop”")).toBeInTheDocument();
    await user.click(await chip(/^Workshop/));
    expect(
      await screen.findByRole("button", { name: "Download Agenda.txt" }),
    ).toBeInTheDocument();
  });

  it("that are too big aren't added, and the editor says so", async () => {
    const { user } = renderApp({ hash: WEEK });
    await chip(/^Design review/);
    await user.keyboard("c");
    const form = await editor("New event");
    const big = textFile("Film.mp4");
    Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
    await pick(user, form, big);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "That would be 26 MB of files; an event here takes 25 MB at most.",
    );
    expect(within(form).queryByText("Film.mp4")).not.toBeInTheDocument();
  });

  it("in Drive need the permission first, and name the guests who can't read them", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const app = renderApp({ hash: WEEK, filesInDrive: true });
    const { user } = app;
    calendarOf(app).unshareable = ["mia.steiner@example.com"];
    const [standup] = await screen.findAllByRole("button", {
      name: /^Stand-up/,
    });
    await user.click(standup!);
    await user.keyboard("e");
    const form = await editor("Edit event");
    await within(form).findByDisplayValue("Stand-up");
    await pick(user, form, textFile());
    const save = within(form).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await user.click(
      within(form).getByRole("button", { name: "Allow Google Drive" }),
    );
    expect(
      await within(form).findByText(
        "New files go into your Google Drive, and the guests can read them there.",
      ),
    ).toBeInTheDocument();
    await user.click(save);
    await user.click(await screen.findByRole("button", { name: "This event" }));
    await user.click(await screen.findByRole("button", { name: "Don’t send" }));
    expect(
      await toastText(
        /^Saved, but Google Drive didn’t share “Agenda\.txt” with .*mia\.steiner@example\.com/i,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in Drive" }));
    expect(open).toHaveBeenCalledWith(
      "https://drive.example/file",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("don't get lost when the event can't be saved", async () => {
    const app = renderApp({ hash: WEEK });
    const { user } = app;
    await chip(/^Design review/);
    await user.keyboard("c");
    const form = await editor("New event");
    await user.keyboard("Workshop");
    await pick(user, form, textFile());
    calendarOf(app).failWrites = true;
    await user.click(within(form).getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Open again" }));
    expect(
      await within(await editor("New event")).findByText("Agenda.txt"),
    ).toBeInTheDocument();
  });
});

describe("the work demo account's calendar", () => {
  it("is its own, next to the other account's", async () => {
    const app = renderApp({ hash: WEEK, workAccount: true });
    expect(await chip(/^Project sync/)).toBeInTheDocument();
    expect(await chip(/^Design review/)).toBeInTheDocument();
    expect(app.services.registry.list()[1]?.account.id).toBe(
      DEMO_WORK_ACCOUNT.id,
    );
  });
});
