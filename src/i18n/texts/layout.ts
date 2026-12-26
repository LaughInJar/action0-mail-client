const en = {
  messageList: "Message list",
  message: "Message",
  folders: "Folders",
  closePanel: (label: string) => `Close ${label}`,
  resize: (label: string) => `Resize ${label}`,
  dropToCompose: "Drop to start a new mail with these files",
  reconnectExpired: (email: string) =>
    `Reconnect ${email} to keep reading mail.`,
  reconnectSoon: (email: string) => `The session for ${email} expires soon.`,
  reconnect: "Reconnect",
  // A part of the app (or all of it) that failed or couldn't be loaded.
  failed: {
    part: "This part of action0 couldn’t be shown. Reloading usually helps.",
    app: "Something went wrong in action0. Reloading usually helps.",
    reason: (why: string) => `Reason: ${why}`,
    reload: "Reload",
    startOver: "Start from the beginning",
    toMail: "Back to the mail",
  },
  // The native apps can't read the sign-ins they kept.
  keychain: {
    locked:
      "The system’s keychain is locked, so action0 can’t read your saved sign-ins.",
    waiting:
      "The system’s keychain doesn’t answer, so action0 can’t read your saved sign-ins.",
    retry: "Try again",
    skip: "Continue without",
    ready: "Your saved sign-ins are back. Reload action0 to use them.",
    reload: "Reload",
  },
  theme: "Theme",
  themeSystem: "System",
  themeSystemHint: "System theme (follows your device)",
  themeLight: "Light",
  themeLightHint: "Light theme",
  themeDark: "Dark",
  themeDarkHint: "Dark theme",
  settings: "Settings",
  compose: "Compose",
  notificationsAsk:
    "Get a notification when new mail arrives while you’re in another tab or app?",
  notificationsOn: "Turn on notifications",
  notNow: "Not now",
  notifyMany: (n: number) => `${n} new messages`,
  notifyOne: "New message",
  titleReconnect: (app: string) => `Reconnect – ${app}`,
  openLink: "Open",
};

const de: typeof en = {
  messageList: "Nachrichtenliste",
  message: "Nachricht",
  folders: "Ordner",
  closePanel: (label) => `${label} schließen`,
  resize: (label) => `Breite ändern: ${label}`,
  dropToCompose:
    "Loslassen, um eine neue E-Mail mit diesen Dateien zu beginnen",
  reconnectExpired: (email) =>
    `Verbinde ${email} neu, um weiter E-Mails zu lesen.`,
  reconnectSoon: (email) => `Die Sitzung für ${email} läuft bald ab.`,
  reconnect: "Neu verbinden",
  failed: {
    part: "Dieser Teil von action0 konnte nicht angezeigt werden. Neu laden hilft meistens.",
    app: "In action0 ist etwas schiefgegangen. Neu laden hilft meistens.",
    reason: (why) => `Grund: ${why}`,
    reload: "Neu laden",
    startOver: "Von vorne beginnen",
    toMail: "Zurück zur Mail",
  },
  keychain: {
    locked:
      "Der Schlüsselbund des Systems ist gesperrt, deshalb kann action0 deine gespeicherten Anmeldungen nicht lesen.",
    waiting:
      "Der Schlüsselbund des Systems antwortet nicht, deshalb kann action0 deine gespeicherten Anmeldungen nicht lesen.",
    retry: "Nochmal versuchen",
    skip: "Ohne weitermachen",
    ready:
      "Deine gespeicherten Anmeldungen sind wieder da. Lade action0 neu, um sie zu verwenden.",
    reload: "Neu laden",
  },
  theme: "Design",
  themeSystem: "System",
  themeSystemHint: "Systemdesign (wie dein Gerät)",
  themeLight: "Hell",
  themeLightHint: "Helles Design",
  themeDark: "Dunkel",
  themeDarkHint: "Dunkles Design",
  settings: "Einstellungen",
  compose: "Schreiben",
  notificationsAsk:
    "Benachrichtigt werden, wenn neue E-Mails ankommen, während du in einem anderen Tab oder einer anderen App bist?",
  notificationsOn: "Benachrichtigungen einschalten",
  notNow: "Jetzt nicht",
  notifyMany: (n) => `${n} neue Nachrichten`,
  notifyOne: "Neue Nachricht",
  titleReconnect: (app) => `Neu verbinden – ${app}`,
  openLink: "Öffnen",
};

export const layout = { en, de };
