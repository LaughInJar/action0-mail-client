import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSetup } from "../accounts/types";
import { createGoogleAndroidSetup } from "../app/googleSetup";
import { validateMicrosoftClientId } from "../app/microsoftSetup";
import { createDemoData, DEMO_MAILBOX } from "../providers/fake/demoData";
import {
  createDemoModule,
  DEMO_ACCOUNT,
  DEMO_WORK_ACCOUNT,
} from "../providers/fake/module";
import { fakeAndroidPlatform } from "../test/androidPlatform";
import { demoHash, renderApp, TEST_NOW } from "../test/renderApp";

vi.setConfig({ testTimeout: 15_000 });

const subject = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
const composer = (name: string | RegExp) =>
  screen.findByRole("dialog", { name }, { timeout: 5000 });
const settings = async (user: ReturnType<typeof renderApp>["user"]) => {
  await user.click(screen.getByRole("button", { name: "Settings" }));
  return screen.findByRole("dialog", { name: "Settings" }, { timeout: 5000 });
};

describe("the Android app", () => {
  it("writes a mail with what another app shares", async () => {
    const android = fakeAndroidPlatform();
    renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    act(() => {
      android.share({
        to: ["anna@example.org"],
        subject: "Photos",
        text: "From the weekend",
        files: [new File(["jpeg"], "lake.jpg", { type: "image/jpeg" })],
      });
    });
    const dialog = await composer("Photos");
    expect(
      within(dialog).getByRole("button", { name: "Remove anna@example.org" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent("From the weekend");
    expect(await within(dialog).findByText("lake.jpg")).toBeInTheDocument();
  });

  it("opens the message a notification is about", async () => {
    const android = fakeAndroidPlatform();
    renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    act(() => {
      android.open({
        kind: "message",
        accountId: "demo:demo@example.com",
        messageId: "invoice",
      });
    });
    expect(await subject("Your invoice 2026-1043")).toBeInTheDocument();
  });

  it("turns the background check on and off with the notifications setting", async () => {
    const android = fakeAndroidPlatform();
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const configure = android.platform.mobile.configureBackground;
    await waitFor(() => {
      expect(configure).toHaveBeenLastCalledWith({
        enabled: true,
        texts: {
          newMessages: "{count} new messages",
          noSubject: "(no subject)",
          scheduledSent: "Sent your scheduled mail “{subject}”",
          scheduledUnsure: expect.stringMatching(
            /^Your scheduled mail “\{subject\}” may have been sent/,
          ) as unknown,
          snoozeBack: "Back from snooze: {subject}",
        },
        device: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
        focused: [],
      });
    });
    const dialog = await settings(user);
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /^Notifications for new mail/,
    });
    expect(checkbox).toHaveAccessibleName(/about every 15 minutes/);
    await user.click(checkbox);
    expect(configure).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("hands the times scheduled mail is due to a background job", async () => {
    const android = fakeAndroidPlatform();
    const { services, user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const provider = services.registry.get(DEMO_ACCOUNT.id)?.provider;
    const sendAt = Date.now() + 60 * 60_000;
    const draft = {
      to: [{ address: "anna@example.org" }],
      cc: [],
      bcc: [],
      subject: "Later",
      html: "<p>Hi</p>",
      text: "Hi",
      attachments: [],
    };
    await act(async () => {
      const saved = await provider?.saveDraft(draft);
      if (saved)
        await provider?.scheduleDraft(
          { ...draft, id: saved.id },
          { sendAt: new Date(sendAt), by: "phone" },
        );
      await services.queryClient.invalidateQueries();
    });
    await waitFor(() => {
      expect(android.platform.mobile.scheduleSends).toHaveBeenLastCalledWith([
        sendAt,
      ]);
    });

    // While it's open in the composer, the job must not send it.
    const [item] = (
      (await provider?.listMessages({
        mailboxId: DEMO_MAILBOX.drafts,
        limit: 10,
      })) ?? { items: [] }
    ).items.filter((message) => message.subject === "Later");
    act(() => {
      if (item)
        services.router.navigate({
          accountId: DEMO_ACCOUNT.id,
          mailboxId: DEMO_MAILBOX.drafts,
          messageId: item.id,
        });
    });
    await subject("Later");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await screen.findByRole("dialog", { name: "Later" });
    await waitFor(() => {
      expect(android.platform.mobile.scheduleSends).toHaveBeenLastCalledWith(
        [],
      );
    });
  });

  it("asks once to turn on notifications, in its own words", async () => {
    const android = fakeAndroidPlatform({ notificationsAllowed: false });
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    expect(
      screen.getByText(
        "Get a notification when new mail arrives while action0 isn't open?",
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Turn on notifications" }),
    );
    expect(android.platform.notifications.request).toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Turn on notifications" }),
    ).not.toBeInTheDocument();
  });

  it("tells the background check which new mail is on screen already", async () => {
    const android = fakeAndroidPlatform();
    renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const { synced } = android.platform.mobile;
    await waitFor(() => {
      expect(synced).toHaveBeenCalled();
    });
    // Leaving the app: everything it shows by then.
    synced.mockClear();
    act(() => {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(synced).toHaveBeenCalledWith(
      DEMO_ACCOUNT.id,
      expect.arrayContaining(["welcome"]),
    );
  });

  it("says when the check for a newer release failed", async () => {
    const android = fakeAndroidPlatform();
    android.platform.mobile.checkForUpdate.mockRejectedValue(
      new Error("HTTP 403"),
    );
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const app = within(await settings(user)).getByRole("region", {
      name: "App",
    });
    await user.click(
      within(app).getByRole("button", { name: "Check for updates" }),
    );
    expect(
      await within(app).findByText(
        "action0 couldn’t check for a newer version: HTTP 403",
      ),
    ).toBeInTheDocument();
    expect(app).not.toHaveTextContent("action0 is up to date.");
  });

  it("says when a newer release is out, and links to it", async () => {
    const url =
      "https://github.com/LaughInJar/action0-mail-client/releases/tag/v0.2.0";
    const android = fakeAndroidPlatform({ release: { version: "0.2.0", url } });
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const bar = await screen.findByText(
      "action0 0.2.0 is available for Android.",
    );
    await user.click(screen.getByRole("button", { name: "Download" }));
    expect(android.platform.openExternal).toHaveBeenCalledWith(url);
    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(bar).not.toBeInTheDocument();
  });

  it("has an App section with the version and update check", async () => {
    const android = fakeAndroidPlatform();
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const dialog = await settings(user);
    const app = within(dialog).getByRole("region", { name: "App" });
    expect(app).toHaveTextContent("Version 0.1.0");
    expect(
      within(app).queryByRole("radio", { name: "Quit" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(app).getByRole("button", { name: "Check for updates" }),
    );
    expect(
      await within(app).findByText("action0 is up to date."),
    ).toBeInTheDocument();
  });

  it("shares attachments with other apps", async () => {
    const android = fakeAndroidPlatform();
    const { user } = renderApp({
      platform: android.platform,
      hash: demoHash("inbox", "invoice"),
    });
    await subject("Your invoice 2026-1043");
    await user.click(
      screen.getByRole("button", { name: "Share invoice-2026-1043.pdf" }),
    );
    await waitFor(() => {
      expect(android.platform.mobile.share).toHaveBeenCalledWith(
        expect.any(Blob),
        "invoice-2026-1043.pdf",
      );
    });
  });

  it("lets the system bars follow the theme", async () => {
    const android = fakeAndroidPlatform();
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const setTheme = android.platform.mobile.setTheme;
    await waitFor(() => {
      expect(setTheme).toHaveBeenLastCalledWith(false, expect.any(String));
    });
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => {
      expect(setTheme).toHaveBeenLastCalledWith(true, expect.any(String));
    });
  });

  it("shows the Android checklist for Microsoft", async () => {
    const android = fakeAndroidPlatform();
    const setups = (): ProviderSetup[] => [
      createGoogleAndroidSetup(),
      {
        type: "microsoft",
        current: () => undefined,
        validate: validateMicrosoftClientId,
        apply: () => undefined,
      },
    ];
    const { user } = renderApp({
      signedIn: false,
      platform: android.platform,
      modules: [
        createDemoModule({
          latencyMs: 0,
          data: () => createDemoData(TEST_NOW),
        }),
      ],
      setups,
    });
    await user.click(
      screen.getByRole("button", { name: /^Microsoft.*One-time setup/ }),
    );
    // Entra's Android platform: the package and the signature hash, and the
    // redirect it makes of them.
    expect(screen.getByText("app.action0.mail")).toBeInTheDocument();
    expect(
      screen.getByText("ga0RGNYHvNM5d0SLGQfpQWAPGJ8="),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "msauth://app.action0.mail/ga0RGNYHvNM5d0SLGQfpQWAPGJ8%3D",
      ),
    ).toBeInTheDocument();
  });
});

describe("home screen widgets", () => {
  /** The last feed handed over. */
  const lastFeed = (android: ReturnType<typeof fakeAndroidPlatform>) => {
    const [feed, waiting] =
      android.platform.mobile.widgets.feed.mock.lastCall ?? [];
    return { feed, waiting };
  };
  /** The app goes to the background: what's pending is handed over at once. */
  const leave = () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    hidden.mockRestore();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(TEST_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("get the accounts and calendars, but no content while there are none", async () => {
    const android = fakeAndroidPlatform();
    renderApp({ platform: android.platform, workAccount: true });
    await subject("Welcome to the demo");
    await waitFor(
      () => {
        expect(lastFeed(android).feed?.calendars.length).toBeGreaterThan(0);
      },
      { timeout: 5000 },
    );
    const { feed, waiting } = lastFeed(android);
    expect(feed?.look).toEqual({ language: "en", theme: "system" });
    expect(feed?.mail.map(({ email, rows }) => [email, rows])).toEqual([
      ["demo@example.com", null],
      ["demo@work.example", null],
    ]);
    expect(new Set(feed?.mail.map(({ color }) => color)).size).toBe(2);
    expect(feed?.calendars.every(({ events }) => events === null)).toBe(true);
    expect(waiting).toEqual([]);
  });

  it("show the newest mail and the next events, and follow changes", async () => {
    const android = fakeAndroidPlatform({ widgets: { mail: true } });
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const subjects = () =>
      lastFeed(android).feed?.mail[0]?.rows?.map((row) => row.subject);
    await waitFor(
      () => {
        expect(subjects()?.[0]).toBe("Welcome to the demo");
      },
      { timeout: 5000 },
    );
    expect(lastFeed(android).feed?.calendars[0]?.events).toBeNull();

    // Archiving shows at the latest when the app is left.
    await user.keyboard("a");
    await waitFor(() => {
      leave();
      expect(subjects()).not.toContain("Welcome to the demo");
    });

    act(() => {
      android.setWidgets({ agenda: true });
    });
    await waitFor(
      () => {
        const events = lastFeed(android).feed?.calendars.flatMap(
          (calendar) => calendar.events ?? [],
        );
        expect(events?.length).toBeGreaterThan(0);
      },
      { timeout: 5000 },
    );
  });

  it("open a message from all inboxes, an Inbox, a day and an event", async () => {
    const android = fakeAndroidPlatform();
    const { services } = renderApp({
      platform: android.platform,
      workAccount: true,
      viewport: "narrow",
    });
    await screen.findByRole("option", { name: /Welcome to the demo/ });
    act(() => {
      android.open({
        kind: "message",
        accountId: DEMO_ACCOUNT.id,
        messageId: "invoice",
        all: true,
      });
    });
    expect(await subject("Your invoice 2026-1043")).toBeInTheDocument();
    expect(services.router.getRoute()?.unified).toBe(true);

    act(() => {
      android.open({ kind: "inbox", accountId: DEMO_ACCOUNT.id });
    });
    await waitFor(() => {
      expect(services.router.getRoute()).toEqual({
        accountId: DEMO_ACCOUNT.id,
        mailboxId: DEMO_MAILBOX.inbox,
      });
    });
    act(() => {
      android.open({ kind: "inbox" });
    });
    await waitFor(() => {
      expect(services.router.getRoute()?.unified).toBe(true);
    });

    act(() => {
      android.open({ kind: "day", date: "2026-10-19" });
    });
    expect(services.router.getCalendarRoute()).toEqual({
      view: "day",
      date: "2026-10-19",
    });
    act(() => {
      android.open({
        kind: "event",
        source: DEMO_ACCOUNT.id,
        eventId: "x",
        date: "2026-10-20",
      });
    });
    expect(services.router.getCalendarRoute()).toEqual({
      view: "day",
      date: "2026-10-20",
      event: JSON.stringify([DEMO_ACCOUNT.id, "x"]),
    });
    act(() => {
      android.open({ kind: "newEvent" });
    });
    expect(services.router.getCalendarRoute()?.create?.from).toMatch(
      /^2026-10-18T/,
    );
  });

  it("start a new mail from the widget's account", async () => {
    const android = fakeAndroidPlatform();
    const { services } = renderApp({
      platform: android.platform,
      workAccount: true,
    });
    await subject("Welcome to the demo");
    act(() => {
      android.open({ kind: "compose", accountId: DEMO_WORK_ACCOUNT.id });
    });
    await composer("New message");
    expect(services.uiStore.getState().composer?.accountId).toBe(
      DEMO_WORK_ACCOUNT.id,
    );
  });

  it("are added from Settings where the launcher allows it", async () => {
    const android = fakeAndroidPlatform();
    const { user } = renderApp({ platform: android.platform });
    await subject("Welcome to the demo");
    const dialog = await settings(user);
    const group = await within(dialog).findByRole("group", {
      name: "Home screen widgets",
    });
    await user.click(
      await within(group).findByRole("button", { name: "Add Agenda widget" }),
    );
    expect(android.platform.mobile.widgets.pin).toHaveBeenCalledWith("agenda");
    act(() => {
      android.setWidgets({ canPin: false });
    });
    await waitFor(() => {
      expect(within(group).queryByRole("button")).toBeNull();
    });
  });
});
