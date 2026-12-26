import { vi } from "vitest";
import type {
  AvailableRelease,
  OpenTarget,
  Platform,
  SharedContent,
  WidgetControls,
  WidgetsPresent,
} from "../platform/types";

/**
 * An Android {@link Platform} for UI tests: everything is a spy, and what
 * the Kotlin side reports (a share, a notification's tap, widgets, a `mailto:` link)
 * can be fired by hand.
 */
export function fakeAndroidPlatform({
  release = null,
  notificationsAllowed = true,
  widgets = {},
}: {
  readonly release?: AvailableRelease | null;
  readonly notificationsAllowed?: boolean;
  /** The home screen widgets there are at start. */
  readonly widgets?: Partial<WidgetsPresent>;
} = {}) {
  const shares = new Set<(shared: SharedContent) => void>();
  const opens = new Set<(target: OpenTarget) => void>();
  const composes = new Set<(mailto: string) => void>();
  const widgetChanges = new Set<() => void>();
  let present: WidgetsPresent = {
    mail: false,
    agenda: false,
    canPin: true,
    ...widgets,
  };
  const subscribe =
    <T>(set: Set<T>) =>
    (listener: T) => {
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    };
  const openExternal = vi.fn<(url: string) => void>();
  const platform = {
    kind: "android",
    openExternal,
    followLink: vi.fn(() => true),
    print: vi.fn(() => Promise.resolve()),
    saveFile: vi.fn(() => Promise.resolve()),
    openFileLater: vi.fn(() => vi.fn(() => Promise.resolve())),
    notifications: {
      supported: () => true,
      allowed: () => notificationsAllowed,
      mustAsk: true,
      request: vi.fn(() => Promise.resolve("granted" as const)),
      show: vi.fn(),
    },
    setUnreadCount: vi.fn(),
    onPollRequest: () => () => undefined,
    onCompose: subscribe(composes),
    onShare: subscribe(shares),
    onOpen: subscribe(opens),
    mobile: {
      version: "0.1.0",
      os: "android",
      package: "app.action0.mail",
      signatureHash: "ga0RGNYHvNM5d0SLGQfpQWAPGJ8=",
      microsoftRedirect:
        "msauth://app.action0.mail/ga0RGNYHvNM5d0SLGQfpQWAPGJ8%3D",
      share: vi.fn(() => Promise.resolve()),
      checkForUpdate: vi.fn(() => Promise.resolve(release)),
      setTheme: vi.fn(),
      configureBackground: vi.fn(() => Promise.resolve()),
      scheduleSends: vi.fn(() => Promise.resolve()),
      synced: vi.fn<
        (accountId: string, known: readonly string[]) => Promise<void>
      >(() => Promise.resolve()),
      widgets: {
        present: () => Promise.resolve(present),
        onChange: subscribe(widgetChanges),
        feed: vi.fn<WidgetControls["feed"]>(() => Promise.resolve()),
        pin: vi.fn<WidgetControls["pin"]>(() => Promise.resolve()),
      },
    },
  } satisfies Platform;
  return {
    platform,
    share: (shared: SharedContent) => {
      for (const listener of shares) listener(shared);
    },
    open: (target: OpenTarget) => {
      for (const listener of opens) listener(target);
    },
    /** Widgets come or go on the home screen. */
    setWidgets: (change: Partial<WidgetsPresent>) => {
      present = { ...present, ...change };
      for (const listener of widgetChanges) listener();
    },
    compose: (mailto: string) => {
      for (const listener of composes) listener(mailto);
    },
  };
}
