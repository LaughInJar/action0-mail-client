import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderSetup } from "../accounts/types";
import { createGoogleAndroidSetup } from "../app/googleSetup";
import { validateMicrosoftClientId } from "../app/microsoftSetup";
import { createDemoData, DEMO_MAILBOX } from "../providers/fake/demoData";
import { createDemoModule, DEMO_ACCOUNT } from "../providers/fake/module";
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
