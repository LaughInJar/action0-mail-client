const en = {
  // The composer.
  sendLater: "Send later",
  menu: "Send later…",
  /** The menu's button next to Send (and the clock on phones). */
  options: "More send options (Ctrl+Shift+Enter)",
  presets: {
    "this-afternoon": "This afternoon",
    "tomorrow-morning": "Tomorrow morning",
    "tomorrow-afternoon": "Tomorrow afternoon",
    "monday-morning": "Monday morning",
  },
  lastPicked: "As last time",
  pickTime: "Pick date & time…",
  pickTitle: "Send later",
  date: "Date",
  time: "Time",
  schedule: "Schedule",
  cancel: "Cancel",
  mustBeLater: "Pick a time at least a minute from now.",
  /** The composer's line above a scheduled mail. */
  scheduledLine: (when: string) => `Scheduled for ${when}`,
  dontSchedule: "Don’t schedule",
  /** Instead of it, once that time came while the mail was being edited. */
  overdueLine: (when: string) =>
    `The send time (${when}) has passed. The mail doesn’t go out on its own.`,
  newTime: "New time",
  // Closing such a mail asks.
  overdue: {
    title: "The send time has passed",
    message: (subject: string, when: string) =>
      `“${subject}” was scheduled for ${when}.`,
    send: "Send now",
    time: "Pick a new time…",
    draft: "Keep as draft",
    back: "Keep writing",
  },
  /** Another mail was opened instead. */
  overdueKept: (subject: string) =>
    `“${subject}” is in Drafts. Its send time has passed, so it doesn’t go out on its own.`,
  sendNow: "Send now",
  // Toasts.
  scheduledFor: (when: string) => `Scheduled for ${when}`,
  rescheduled: (when: string) => `Rescheduled for ${when}`,
  unscheduled: "Back in Drafts",
  sent: (subject: string) => `Sent your scheduled mail “${subject}”`,
  sentWithoutCopy: (subject: string, why: string) =>
    `Sent your scheduled mail “${subject}”, but there’s no copy in Sent: ${why}`,
  couldntSchedule: "Couldn’t schedule the mail",
  couldntUnschedule: "Couldn’t take the mail back",
  couldntSend: "Couldn’t send the scheduled mail",
  /** After why it couldn't be sent. */
  triesAgain: "action0 tries again.",
  couldntReschedule: (when: string) =>
    `Couldn’t change the time. The mail still goes out ${when}`,
  notScheduled: (subject: string) =>
    `“${subject}” isn’t scheduled any more. It’s in Drafts.`,
  // A scheduled mail in the reader.
  banner: (when: string) => `This mail goes out ${when}.`,
  bannerHeld: "Outlook sends it, even with action0 closed.",
  bannerDrafts:
    "action0 sends it if it’s running then (in a browser tab or the action0 app).",
  changeTime: "Change time",
  edit: "Edit",
  cancelSend: "Cancel send",
  // Commands (the command palette).
  commandSendNow: "Send the scheduled mail now",
  commandChangeTime: "Change the send time",
  commandEdit: "Edit the scheduled mail",
  commandCancel: "Cancel the scheduled send",
  // Mail that wasn't sent in time.
  missed: (count: number, when: string) =>
    count === 1
      ? `1 scheduled mail wasn’t sent (${when})`
      : `${String(count)} scheduled mails weren’t sent (from ${when})`,
  open: "Open",
  dismiss: "Not now",
  /** The connection broke off right after the mail was handed over. */
  unconfirmed: (subject: string) =>
    `Your scheduled mail “${subject}” may have been sent: the connection broke off after it was handed over. It’s in Drafts; check before you send it again.`,
  gotIt: "OK",
};

const de: typeof en = {
  sendLater: "Später senden",
  menu: "Später senden …",
  options: "Weitere Sendeoptionen (Strg+Umschalt+Eingabe)",
  presets: {
    "this-afternoon": "Heute Nachmittag",
    "tomorrow-morning": "Morgen früh",
    "tomorrow-afternoon": "Morgen Nachmittag",
    "monday-morning": "Montag früh",
  },
  lastPicked: "Wie zuletzt",
  pickTime: "Datum und Uhrzeit wählen …",
  pickTitle: "Später senden",
  date: "Datum",
  time: "Uhrzeit",
  schedule: "Planen",
  cancel: "Abbrechen",
  mustBeLater: "Wähle eine Zeit mindestens eine Minute ab jetzt.",
  scheduledLine: (when: string) => `Geplant für ${when}`,
  dontSchedule: "Nicht planen",
  overdueLine: (when: string) =>
    `Die Sendezeit (${when}) ist vorbei. Die Mail geht nicht von selbst raus.`,
  newTime: "Neue Zeit",
  overdue: {
    title: "Die Sendezeit ist vorbei",
    message: (subject: string, when: string) =>
      `„${subject}“ war für ${when} geplant.`,
    send: "Jetzt senden",
    time: "Neue Zeit wählen …",
    draft: "Als Entwurf behalten",
    back: "Weiter bearbeiten",
  },
  overdueKept: (subject: string) =>
    `„${subject}“ liegt in den Entwürfen. Die Sendezeit ist vorbei, sie geht nicht von selbst raus.`,
  sendNow: "Jetzt senden",
  scheduledFor: (when: string) => `Geplant für ${when}`,
  rescheduled: (when: string) => `Neu geplant für ${when}`,
  unscheduled: "Zurück in den Entwürfen",
  sent: (subject: string) => `Geplante Mail „${subject}“ gesendet`,
  sentWithoutCopy: (subject: string, why: string) =>
    `Geplante Mail „${subject}“ gesendet, aber ohne Kopie in „Gesendet“: ${why}`,
  couldntSchedule: "Die Mail konnte nicht geplant werden",
  couldntUnschedule: "Die Mail konnte nicht zurückgeholt werden",
  couldntSend: "Die geplante Mail konnte nicht gesendet werden",
  triesAgain: "action0 versucht es weiter.",
  couldntReschedule: (when: string) =>
    `Die Zeit konnte nicht geändert werden. Die Mail geht weiter ${when} hinaus`,
  notScheduled: (subject: string) =>
    `„${subject}“ ist nicht mehr geplant und liegt in den Entwürfen.`,
  banner: (when: string) => `Diese Mail geht ${when} hinaus.`,
  bannerHeld: "Outlook sendet sie, auch wenn action0 geschlossen ist.",
  bannerDrafts:
    "action0 sendet sie, wenn es dann läuft (in einem Browser-Tab oder in der action0-App).",
  changeTime: "Zeit ändern",
  edit: "Bearbeiten",
  cancelSend: "Senden abbrechen",
  commandSendNow: "Geplante Mail jetzt senden",
  commandChangeTime: "Sendezeit ändern",
  commandEdit: "Geplante Mail bearbeiten",
  commandCancel: "Geplantes Senden abbrechen",
  missed: (count: number, when: string) =>
    count === 1
      ? `1 geplante Mail wurde nicht gesendet (${when})`
      : `${String(count)} geplante Mails wurden nicht gesendet (ab ${when})`,
  open: "Öffnen",
  dismiss: "Nicht jetzt",
  unconfirmed: (subject: string) =>
    `Deine geplante Mail „${subject}“ wurde vielleicht schon gesendet: Die Verbindung brach ab, nachdem sie übergeben war. Sie liegt in den Entwürfen; prüfe das, bevor du sie noch einmal sendest.`,
  gotIt: "OK",
};

export const schedule = { en, de };
