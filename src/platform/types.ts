/**
 * What differs between the web app, the desktop app and the Android app:
 * opening links and files, notifications, the unread count on icons,
 * content shared from other apps, and each app's own controls. The UI only
 * knows this interface; `web.ts` is the browser, `native/` the Tauri apps.
 */

/** A notification about new mail. */
export interface Notice {
  readonly title: string;
  readonly body: string;
  /** A notification with the same tag replaces the earlier one. */
  readonly tag: string;
  /** A click on it (the app comes forward first). */
  readonly onClick: () => void;
  /**
   * Where a click leads if the app has to open again first (the installed
   * web app, closed meanwhile): a page address with the route, e.g.
   * `/#/<account>/<mailbox>/<message>`.
   */
  readonly url?: string;
}

/** System notifications. */
export interface NotificationsPort {
  /** They can be shown at all here. */
  readonly supported: () => boolean;
  /** They may be shown (the user allowed them). */
  readonly allowed: () => boolean;
  /** Allowing them takes asking the user first (the browser's prompt). */
  readonly mustAsk: boolean;
  readonly request: () => Promise<NotificationPermission>;
  readonly show: (notice: Notice) => void;
}

/** A file to open with whatever shows it (e.g. a PDF viewer). */
export interface OpenedFile {
  readonly blob: Blob;
  readonly name: string;
  /** The media type it opens as. */
  readonly type: string;
}

/** A newer version of the desktop app. */
export interface AppUpdate {
  readonly version: string;
  /**
   * Downloads it, asks `ready` whether the app may restart now, then
   * installs it and restarts. Resolves with false if it may not.
   */
  readonly install: (ready: () => Promise<boolean>) => Promise<boolean>;
}

/** Texts of the tray menu. */
export interface TrayTexts {
  readonly show: string;
  readonly compose: string;
  readonly quit: string;
}

/** How making action0 the default mail app went. */
export type DefaultMailAppResult = "done" | "settings" | "manual";

/**
 * The installable web app (PWA): installing it, its updates and email
 * links. The web app only.
 */
export interface PwaControls {
  /** It runs installed (its own window). */
  readonly installed: () => boolean;
  /** The browser offers installing it (Chrome, Edge, Android). */
  readonly canInstall: () => boolean;
  /** Asks the browser to install it; true if the user agreed. */
  readonly install: () => Promise<boolean>;
  /** Installing takes the browser's own menu here: Safari on iOS or the Mac. */
  readonly installSteps: () => "ios" | "macSafari" | undefined;
  /** `mailto:` links can open in action0 (the browser asks first). */
  readonly emailLinks: {
    readonly supported: boolean;
    readonly register: () => void;
  };
  /** A new version is ready to take over. */
  readonly updateReady: () => boolean;
  /** Switches to the new version (the page reloads). */
  readonly reload: () => void;
  /** Announces changes to the above. */
  readonly subscribe: (listener: () => void) => () => void;
}

/** What only the desktop app has. */
export interface DesktopControls {
  readonly version: string;
  /** "linux", "windows", "macos". */
  readonly os: string;
  /**
   * Accounts stay signed in across restarts: the OS keychain keeps the
   * vault's key. Without one, they stay signed in only until quitting.
   */
  readonly keychain: boolean;
  /** Closing the window keeps the app in the tray; the tray menu's texts. */
  readonly configure: (options: {
    readonly closeToTray: boolean;
    readonly texts: TrayTexts;
  }) => void;
  /** The window was closed into the tray. */
  readonly onClosedToTray: (listener: () => void) => () => void;
  readonly autostart: {
    readonly get: () => Promise<boolean>;
    readonly set: (on: boolean) => Promise<void>;
  };
  readonly makeDefaultMailApp: () => Promise<DefaultMailAppResult>;
  /** A newer version, or null if there's none; rejects if it can't tell. */
  readonly checkForUpdate: () => Promise<AppUpdate | null>;
  /**
   * Tells the shell whether quitting would lose mail. While it would, the
   * tray's Quit and closing the window don't quit but ask the UI
   * ({@link onQuitRequest}), which says it again right away as its answer:
   * a UI that hangs can't keep the app from quitting.
   */
  readonly setUnsent: (unsent: boolean) => void;
  /** The user wants to quit while mail would be lost: ask, then {@link quit}. */
  readonly onQuitRequest: (listener: () => void) => () => void;
  /** Quits right away, without asking. */
  readonly quit: () => void;
}

/** What another app shared into action0 (Android's "Share → action0"). */
export interface SharedContent {
  readonly text?: string;
  readonly subject?: string;
  /** Addresses to write to. */
  readonly to: readonly string[];
  readonly files: readonly File[];
}

/** Where a tap on a notification or a widget opens the app. */
export type OpenTarget =
  | {
      readonly kind: "message";
      readonly accountId: string;
      readonly messageId: string;
      /** From a list of all inboxes: Back leads there. */
      readonly all?: true;
    }
  /** An account's Inbox, or without one all inboxes. */
  | { readonly kind: "inbox"; readonly accountId?: string }
  | {
      readonly kind: "event";
      /** The calendar source's key (see `CalendarSource`). */
      readonly source: string;
      readonly eventId: string;
      /** The day it was listed on, "YYYY-MM-DD". */
      readonly date: string;
    }
  | { readonly kind: "day"; readonly date: string }
  /** A new mail (from that account), a new event. */
  | { readonly kind: "compose"; readonly accountId?: string }
  | { readonly kind: "newEvent" };

/** A home screen widget of the Android app. */
export type WidgetKind = "mail" | "agenda";

/** Which home screen widgets there are. */
export interface WidgetsPresent {
  readonly mail: boolean;
  readonly agenda: boolean;
  /** The launcher lets action0 offer one. */
  readonly canPin: boolean;
}

/** A message as the Inbox widget shows it. */
export interface WidgetMail {
  readonly id: string;
  /** The sender's name, else address. */
  readonly from: string;
  readonly subject: string;
  readonly snippet: string;
  /** Epoch ms. */
  readonly received: number;
  readonly unread: boolean;
}

/** An event as the Agenda widget shows it. */
export interface WidgetEvent {
  readonly id: string;
  readonly title: string;
  /** Epoch ms, or the day of an all-day event ("YYYY-MM-DD"; an end is exclusive). */
  readonly start: number | string;
  readonly end: number | string;
  readonly place: string;
  /** "#rrggbb", if it isn't its calendar's. */
  readonly color?: string;
}

/**
 * What the widgets show and need to fill themselves while the app isn't
 * open. `null` content isn't loaded: what the widgets have stays.
 */
export interface WidgetFeed {
  readonly look: { readonly language: string; readonly theme: string };
  /** Every account, in the app's order. */
  readonly mail: readonly {
    readonly key: string;
    readonly email: string;
    /** "#rrggbb". */
    readonly color: string;
    /** Its Inbox is split (Outlook's Focused Inbox): only Focused counts. */
    readonly focused: boolean;
    readonly unread: number;
    /** The newest Inbox mail, newest first. */
    readonly rows: readonly WidgetMail[] | null;
    /** It needs reconnecting. */
    readonly signIn: boolean;
  }[];
  /** The ticked calendars. */
  readonly calendars: readonly {
    readonly source: string;
    readonly label: string;
    readonly id: string;
    readonly color: string;
    /** Who loads its events while the app isn't open (`app`: nobody). */
    readonly loader: "google" | "microsoft" | "app";
    readonly events: readonly WidgetEvent[] | null;
    readonly signIn: boolean;
  }[];
}

/** A calendar source whose calendars aren't known right now. */
export interface WaitingSource {
  readonly source: string;
  readonly signIn: boolean;
}

/** The Android app's home screen widgets. */
export interface WidgetControls {
  readonly present: () => Promise<WidgetsPresent>;
  /** One came, went or shows something else. */
  readonly onChange: (listener: () => void) => () => void;
  /**
   * Hands over what the app shows; it's kept only for widgets there are.
   * Known calendars of `waiting` sources stay.
   */
  readonly feed: (
    feed: WidgetFeed,
    waiting: readonly WaitingSource[],
  ) => Promise<void>;
  /** Android asks whether to put one on the home screen. */
  readonly pin: (kind: WidgetKind) => Promise<void>;
}

/** A newer version of the Android app, to download from its release page. */
export interface AvailableRelease {
  readonly version: string;
  readonly url: string;
}

/** The background check's notification texts, in the interface's language. */
export interface BackgroundTexts {
  /** `{count}` is replaced: "3 new messages". */
  readonly newMessages: string;
  readonly noSubject: string;
  /** A scheduled mail sent while the app wasn't open; `{subject}` is replaced. */
  readonly scheduledSent: string;
  /** One that may have been sent (the server's answer got lost); `{subject}` is replaced. */
  readonly scheduledUnsure: string;
  /** Snoozed mail that came back while the app wasn't open; `{subject}` is replaced. */
  readonly snoozeBack: string;
}

/** What only the Android app has. */
export interface MobileControls {
  readonly version: string;
  /** "android". */
  readonly os: string;
  /** The package name, as Google Cloud and Entra ask for it. */
  readonly package: string;
  /** The signing key's base64 SHA-1, as Google Cloud and Entra ask for it. */
  readonly signatureHash: string;
  /** Microsoft's redirect URI for this build (`msauth://…`). */
  readonly microsoftRedirect: string;
  /** Offers a file to other apps (the share sheet). */
  readonly share: (blob: Blob, name: string) => Promise<void>;
  /** A newer release, or null if there's none; rejects if it can't tell. */
  readonly checkForUpdate: () => Promise<AvailableRelease | null>;
  /** The system bars follow the app's theme (`background`: "#rrggbb"). */
  readonly setTheme: (dark: boolean, background: string) => void;
  /**
   * Turns the check for new mail while the app isn't open on or off;
   * `device`: this app's id for Send later.
   */
  readonly configureBackground: (options: {
    readonly enabled: boolean;
    readonly texts: BackgroundTexts;
    readonly device: string;
    /** Accounts whose Inbox is split (Outlook's Focused Inbox): only Focused mail is new. */
    readonly focused: readonly string[];
  }) => Promise<void>;
  /**
   * When scheduled mail waiting in Drafts is due, or snoozed mail comes
   * back (epoch ms): a background job does it then if the app isn't open.
   */
  readonly scheduleSends: (sends: readonly number[]) => Promise<void>;
  /**
   * The app checked an account for new mail; `known` are the unread Inbox
   * messages it has. The background check doesn't notify about them.
   */
  readonly synced: (
    accountId: string,
    known: readonly string[],
  ) => Promise<void>;
  readonly widgets: WidgetControls;
}

/** Whether the sign-ins of earlier starts can be read. */
export interface VaultState {
  /** The system's keychain can't be read, so neither can they. */
  readonly locked: boolean;
  /** The keychain doesn't answer (yet): asking again opens no dialog. */
  readonly waiting: boolean;
}

/** The vault with the sign-ins, whose key is in the system's keychain. */
export interface VaultControls {
  /** How it was when the app started. */
  readonly state: VaultState;
  /**
   * Asks the keychain again. `quiet`: only if it didn't answer before, so
   * its dialog doesn't come back after the user closed it.
   */
  readonly unlock: (quiet: boolean) => Promise<VaultState>;
  /** Starts the interface over, with the accounts of an unlocked vault. */
  readonly restart: () => void;
}

/** See the module docs. */
export interface Platform {
  readonly kind: "web" | "desktop" | "android";
  /** Opens a web address outside the app (a new tab; the default browser). */
  readonly openExternal: (url: string) => void;
  /**
   * A link was clicked (in the app or in a mail): true if the platform
   * handled it, so the click does nothing else. The web app lets links
   * open as they do (new tabs); the desktop app opens web addresses in the
   * default browser and `mailto:` links in a new mail.
   */
  readonly followLink: (href: string) => boolean;
  /** Saves a file the user downloads. */
  readonly saveFile: (blob: Blob, name: string) => Promise<void>;
  /**
   * Opens the print dialog for the page as it prints (its `@media print`
   * layout); `title` names the job and the PDF it may be saved as.
   * Resolves once the dialog is closed (or handed to the system).
   */
  readonly print: (title: string) => Promise<void>;
  /**
   * Starts opening a file: call it inside the click (popup blockers), then
   * hand over the file once it's loaded, or `null` if loading failed.
   * That rejects if nothing can open the file.
   */
  readonly openFileLater: () => (file: OpenedFile | null) => Promise<void>;
  readonly notifications: NotificationsPort;
  /** The unread count of all inboxes, for the app's icons (`label` describes it). */
  readonly setUnreadCount: (count: number, label: string) => void;
  /** Asks the app to check for mail now (while it's hidden in the tray). */
  readonly onPollRequest: (listener: () => void) => () => void;
  /** Asks the app to write a mail: a `mailto:` link, or "" for an empty one. */
  readonly onCompose: (listener: (mailto: string) => void) => () => void;
  /** Content another app shared, to write a mail with (Android). */
  readonly onShare?: (listener: (shared: SharedContent) => void) => () => void;
  /** A notification or a widget opened the app somewhere (Android). */
  readonly onOpen?: (listener: (target: OpenTarget) => void) => () => void;
  /** The desktop app's own controls. */
  readonly desktop?: DesktopControls;
  /** The Android app's own controls. */
  readonly mobile?: MobileControls;
  /** The kept sign-ins (the native apps). */
  readonly vault?: VaultControls;
  /** The installable web app's own controls (the web app). */
  readonly pwa?: PwaControls;
  /**
   * Spell checking whose languages action0 sets (the Linux app). Elsewhere
   * the browser or the system decides, and Settings says where.
   */
  readonly spelling?: SpellingControls;
}

/** The languages the web view checks spelling in. */
export interface SpellingControls {
  /** The installed dictionaries, as language tags ("de-AT"). */
  readonly dictionaries: () => Promise<readonly string[]>;
  /** Checks with all of these at once; resolves to the ones that loaded. */
  readonly setLanguages: (
    languages: readonly string[],
  ) => Promise<readonly string[]>;
}
