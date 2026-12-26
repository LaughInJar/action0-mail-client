import type { MailErrorReason } from "../../core/errors";

type Params = Readonly<Record<string, string>>;
type Reasons = Readonly<Record<MailErrorReason, (p: Params) => string>>;

/** The provider a sign-in error is about. */
const provider = (p: Params): string => p.provider ?? "Google";

const enReasons: Reasons = {
  notConnected: () => "This account is no longer connected.",
  signInAgain: (p) => `Please sign in to ${provider(p)} again.`,
  signInUnavailable: (p) => `Could not load ${provider(p)} sign-in.`,
  signInFailed: (p) => `${provider(p)} sign-in failed: ${p.detail ?? ""}`,
  noPlayServices: () =>
    "Google accounts need Google Play services, which this phone doesn't have. Microsoft accounts work without them.",
  signInClosed: (p) => `The ${provider(p)} sign-in window was closed.`,
  signInBlocked: (p) =>
    `The ${provider(p)} sign-in window was blocked. Please allow popups for this site.`,
  accessNotGranted: (p) =>
    `The requested access was not granted. Please allow it in the ${provider(p)} dialog.`,
  unreachable: (p) => `Could not reach ${p.service ?? ""}.`,
  tokenRejected: (p) => `${p.service ?? ""} rejected the access token.`,
  draftGone: () => "This draft no longer exists.",
  noContent: (p) => `No content for “${p.name ?? ""}”.`,
  onlyTrashSpam: () => "Only Trash and Spam can be emptied.",
  notALabel: (p) => `“${p.name ?? ""}” is not a label.`,
  labelNeedsName: () => "A label needs a name.",
  labelNoSlash: () => "Label names can’t contain “/”.",
  labelExists: (p) => `There’s already a label called “${p.name ?? ""}”.`,
  labelNotAllowed: (p) =>
    `Gmail doesn’t allow the label name “${p.name ?? ""}”.`,
  labelInsideItself: () => "A label can’t go inside itself.",
  systemMailbox: () => "System mailboxes can’t be changed.",
  settingsNotAllowed: () =>
    "Changing Gmail settings wasn’t allowed for this account.",
  peopleApiDisabled: () =>
    "The People API isn't enabled in the Google Cloud project.",
  driveAccessNeeded: () =>
    "Files of Google events need access to Google Drive, which isn't allowed yet.",
  driveApiDisabled: () =>
    "The Google Drive API isn't enabled in the Google Cloud project.",
  eventFilesTooBig: () =>
    "The calendar server doesn't take events with files this big.",
  contactsDeclined: () => "Access to your Google contacts wasn't granted.",
  senderUnreachable: () => "The sender’s server couldn’t be reached.",
  senderRefused: (p) => `The sender’s server refused (${p.status ?? ""}).`,
  needsHttps: () => "One-click unsubscribe needs https.",
  demoRefused: () => "The demo server refused the change.",
  demoContactsOff: () => "Demo contacts are switched off.",
  adminApprovalNeeded: () =>
    "Your organisation only allows this app after an administrator approved it. Ask your IT admin to grant consent for action0 in Microsoft Entra.",
  noArchiveFolder: () =>
    "This mailbox has no Archive folder. Archive a message once in Outlook to create it.",
  notAFolder: (p) => `“${p.name ?? ""}” is not a folder.`,
  notACategory: (p) => `“${p.name ?? ""}” is not a category.`,
  categoryRename: () => "Outlook can’t rename categories.",
  categoryExists: (p) => `There’s already a category called “${p.name ?? ""}”.`,
  categoryNeedsName: () => "A category needs a name.",
  folderNeedsName: () => "A folder needs a name.",
  folderExists: (p) =>
    `There’s already a folder called “${p.name ?? ""}” here.`,
  folderInsideItself: () => "A folder can’t go inside itself.",
  mailTooBig: () =>
    "The mail server refused the mail: it’s too big. Remove some attachments.",
  mailRejected: (p) => `The mail server refused the mail: ${p.detail ?? ""}`,
  sendAsDenied: (p) =>
    `Outlook didn’t allow sending as ${p.address ?? ""}. The account may only send from addresses Microsoft lets it use (for work accounts: “Send as” permission from the administrator).`,
  sendUnconfirmed: () =>
    "The connection broke off after the mail was handed over, so it may have been sent. Check before you send it again.",
  notScheduled: () => "It isn’t scheduled any more and waits in Drafts.",
  attachmentUploadBlocked: (p) =>
    `“${p.name ?? ""}” couldn’t be uploaded: Outlook’s upload server didn’t answer. Files of up to 3 MB always work.`,
  attachmentUploadInterrupted: (p) =>
    `The connection dropped while uploading “${p.name ?? ""}”. The draft tries again when it saves next.`,
  wrongAccount: (p) =>
    `You signed in as ${p.actual ?? ""}, but this account is ${p.expected ?? ""}. Please choose ${p.expected ?? ""}.`,
  peopleUnavailable: () =>
    "Microsoft’s list of people isn’t available for this account.",
  calendarAccessNeeded: () =>
    "This account hasn’t allowed calendar access yet.",
  icsBlocked: (p) =>
    `${p.host ?? "The server"} doesn’t let browser apps read this calendar. Only calendars whose server allows it can be added for now.`,
  icsNotFound: (p) =>
    `There’s no calendar at this address (${p.status ?? ""}). Check the link.`,
  icsUnreadable: () => "This address doesn’t contain a calendar (iCal).",
  icsBadUrl: () => "That isn’t a web address (https:// or webcal://).",
  calendarReadOnly: () => "Events in this calendar can’t be changed.",
  eventGone: () => "This event no longer exists.",
  eventChanged: () =>
    "This event was changed somewhere else meanwhile. The calendar shows it as it is now; try again.",
  repeatFixed: () =>
    "The way this event repeats can’t move to another day. Change only this event, or only the time.",
  calendarUnreadable: () =>
    "The server’s answer couldn’t be read. What you see is as it was last loaded.",
  calendarServerMissing: () =>
    "This account's calendar server isn't set up yet.",
  calendarLoginRefused: (p) =>
    `${p.service ?? "The calendar server"} refused the login. Set up the calendar server again with the right password.`,
  noFilterServer: (p) =>
    `${p.service ?? "This mail server"} offers no filters to mail programs (ManageSieve).`,
  filterExists: () => "There’s already a filter that does exactly this.",
  filtersChanged: () =>
    "The filters were changed somewhere else meanwhile. They show as they are now; try again.",
  filterDoubled: () =>
    "The filter’s old version couldn’t be deleted, so both may be active now. Check the list.",
  ruleNeedsBoth: () =>
    "This rule also looks for a text action0 doesn’t show, so From and To only take whole addresses here. Create a new rule for this.",
  forwardNotAllowed: (p) =>
    `${p.address ?? "This address"} isn’t a verified forwarding address in Gmail yet. Add and verify it in Gmail’s settings first.`,
  filterNeedsCondition: () => "A filter needs at least one condition.",
  filterNeedsAction: () => "A filter needs something to do.",
  contactsAccessNeeded: () =>
    "This account hasn’t allowed access to its contacts yet.",
  contactChanged: () =>
    "This contact was changed somewhere else meanwhile. It shows as it is now; try again.",
  contactGone: () => "This contact no longer exists.",
  photoLost: () =>
    "The previous picture couldn’t be loaded, so it can’t be brought back.",
  addressBookReadOnly: () => "Contacts in this address book can’t be changed.",
  contactsLoginRefused: (p) =>
    `${p.service ?? "The contacts server"} refused the login. Set up the calendar and contacts server again with the right password.`,
  vcardUnreadable: () => "This file doesn’t contain any contacts (vCard).",
};

const deReasons: Reasons = {
  notConnected: () => "Dieses Konto ist nicht mehr verbunden.",
  signInAgain: (p) => `Bitte melde dich erneut bei ${provider(p)} an.`,
  signInUnavailable: (p) =>
    `Die ${provider(p)}-Anmeldung konnte nicht geladen werden.`,
  signInFailed: (p) =>
    `Die ${provider(p)}-Anmeldung ist fehlgeschlagen: ${p.detail ?? ""}`,
  noPlayServices: () =>
    "Google-Konten brauchen die Google-Play-Dienste, die dieses Handy nicht hat. Microsoft-Konten gehen auch ohne.",
  signInClosed: (p) =>
    `Das Fenster der ${provider(p)}-Anmeldung wurde geschlossen.`,
  signInBlocked: (p) =>
    `Das Fenster der ${provider(p)}-Anmeldung wurde blockiert. Bitte erlaube Pop-ups für diese Seite.`,
  accessNotGranted: (p) =>
    `Der angefragte Zugriff wurde nicht erteilt. Bitte erlaube ihn im ${provider(p)}-Fenster.`,
  unreachable: (p) => `${p.service ?? ""} ist nicht erreichbar.`,
  tokenRejected: (p) =>
    `${p.service ?? ""} hat den Zugriffsschlüssel abgelehnt.`,
  draftGone: () => "Dieser Entwurf existiert nicht mehr.",
  noContent: (p) => `Kein Inhalt für „${p.name ?? ""}“.`,
  onlyTrashSpam: () => "Nur Papierkorb und Spam können geleert werden.",
  notALabel: (p) => `„${p.name ?? ""}“ ist kein Label.`,
  labelNeedsName: () => "Ein Label braucht einen Namen.",
  labelNoSlash: () => "Labelnamen dürfen kein „/“ enthalten.",
  labelExists: (p) => `Es gibt schon ein Label „${p.name ?? ""}“.`,
  labelNotAllowed: (p) =>
    `Gmail erlaubt den Labelnamen „${p.name ?? ""}“ nicht.`,
  labelInsideItself: () => "Ein Label kann nicht in sich selbst liegen.",
  systemMailbox: () => "Systemordner können nicht geändert werden.",
  settingsNotAllowed: () =>
    "Für dieses Konto wurde das Ändern der Gmail-Einstellungen nicht erlaubt.",
  peopleApiDisabled: () =>
    "Die People API ist im Google-Cloud-Projekt nicht aktiviert.",
  driveAccessNeeded: () =>
    "Dateien an Google-Terminen brauchen Zugriff auf Google Drive, der noch nicht erlaubt ist.",
  driveApiDisabled: () =>
    "Die Google Drive API ist im Google-Cloud-Projekt nicht aktiviert.",
  eventFilesTooBig: () =>
    "Der Kalenderserver nimmt keine Termine mit so großen Dateien.",
  contactsDeclined: () =>
    "Der Zugriff auf deine Google-Kontakte wurde nicht erteilt.",
  senderUnreachable: () => "Der Server des Absenders ist nicht erreichbar.",
  senderRefused: (p) =>
    `Der Server des Absenders hat abgelehnt (${p.status ?? ""}).`,
  needsHttps: () => "Abbestellen mit einem Klick braucht https.",
  demoRefused: () => "Der Demo-Server hat die Änderung abgelehnt.",
  demoContactsOff: () => "Die Demo-Kontakte sind ausgeschaltet.",
  adminApprovalNeeded: () =>
    "Deine Organisation erlaubt diese App erst, wenn ein Administrator zugestimmt hat. Bitte deine IT, action0 in Microsoft Entra freizugeben.",
  noArchiveFolder: () =>
    "Dieses Postfach hat keinen Archivordner. Archiviere einmal eine Nachricht in Outlook, dann gibt es ihn.",
  notAFolder: (p) => `„${p.name ?? ""}“ ist kein Ordner.`,
  notACategory: (p) => `„${p.name ?? ""}“ ist keine Kategorie.`,
  categoryRename: () => "Outlook kann Kategorien nicht umbenennen.",
  categoryExists: (p) => `Es gibt schon eine Kategorie „${p.name ?? ""}“.`,
  categoryNeedsName: () => "Eine Kategorie braucht einen Namen.",
  folderNeedsName: () => "Ein Ordner braucht einen Namen.",
  folderExists: (p) => `Hier gibt es schon einen Ordner „${p.name ?? ""}“.`,
  folderInsideItself: () => "Ein Ordner kann nicht in sich selbst liegen.",
  mailTooBig: () =>
    "Der Mailserver hat die Mail abgelehnt: Sie ist zu groß. Entferne ein paar Anhänge.",
  mailRejected: (p) =>
    `Der Mailserver hat die Mail abgelehnt: ${p.detail ?? ""}`,
  sendAsDenied: (p) =>
    `Outlook hat das Senden als ${p.address ?? ""} nicht erlaubt. Das Konto darf nur von Adressen senden, die Microsoft ihm erlaubt (bei Arbeitskonten: Berechtigung „Senden als“ vom Administrator).`,
  sendUnconfirmed: () =>
    "Die Verbindung brach ab, nachdem die Mail übergeben war. Vielleicht ist sie schon gesendet: Prüfe das, bevor du sie noch einmal sendest.",
  notScheduled: () => "Sie ist nicht mehr geplant und liegt in den Entwürfen.",
  attachmentUploadBlocked: (p) =>
    `„${p.name ?? ""}“ konnte nicht hochgeladen werden: Der Upload-Server von Outlook hat nicht geantwortet. Dateien bis 3 MB klappen immer.`,
  attachmentUploadInterrupted: (p) =>
    `Die Verbindung ist beim Hochladen von „${p.name ?? ""}“ abgebrochen. Der Entwurf versucht es beim nächsten Speichern noch einmal.`,
  wrongAccount: (p) =>
    `Du hast dich als ${p.actual ?? ""} angemeldet, dieses Konto ist aber ${p.expected ?? ""}. Bitte wähle ${p.expected ?? ""}.`,
  peopleUnavailable: () =>
    "Die Personenliste von Microsoft ist für dieses Konto nicht verfügbar.",
  calendarAccessNeeded: () =>
    "Dieses Konto hat den Kalenderzugriff noch nicht erlaubt.",
  icsBlocked: (p) =>
    `${p.host ?? "Der Server"} lässt Browser-Apps diesen Kalender nicht lesen. Vorerst gehen nur Kalender, deren Server das erlaubt.`,
  icsNotFound: (p) =>
    `Unter dieser Adresse gibt es keinen Kalender (${p.status ?? ""}). Prüf den Link.`,
  icsUnreadable: () => "Diese Adresse enthält keinen Kalender (iCal).",
  icsBadUrl: () => "Das ist keine Webadresse (https:// oder webcal://).",
  calendarReadOnly: () =>
    "Termine in diesem Kalender können nicht geändert werden.",
  eventGone: () => "Diesen Termin gibt es nicht mehr.",
  eventChanged: () =>
    "Dieser Termin wurde inzwischen woanders geändert. Der Kalender zeigt ihn jetzt so, wie er ist; versuch es noch einmal.",
  repeatFixed: () =>
    "Diese Wiederholung lässt sich nicht auf einen anderen Tag verschieben. Ändere nur diesen Termin oder nur die Uhrzeit.",
  calendarUnreadable: () =>
    "Die Antwort des Servers war nicht lesbar. Du siehst den zuletzt geladenen Stand.",
  calendarServerMissing: () =>
    "Der Kalenderserver dieses Kontos ist noch nicht eingerichtet.",
  calendarLoginRefused: (p) =>
    `${p.service ?? "Der Kalenderserver"} hat die Anmeldung abgelehnt. Richte den Kalenderserver mit dem richtigen Passwort neu ein.`,
  noFilterServer: (p) =>
    `${p.service ?? "Dieser Mailserver"} bietet Mailprogrammen keine Filter an (ManageSieve).`,
  filterExists: () => "Es gibt schon einen Filter, der genau das macht.",
  filtersChanged: () =>
    "Die Filter wurden inzwischen woanders geändert. Sie werden jetzt so angezeigt, wie sie sind; versuch es noch einmal.",
  filterDoubled: () =>
    "Die alte Version des Filters konnte nicht gelöscht werden, vielleicht sind jetzt beide aktiv. Sieh in der Liste nach.",
  ruleNeedsBoth: () =>
    "Diese Regel sucht auch nach einem Text, den action0 nicht anzeigt. Von und An nehmen hier deshalb nur ganze Adressen. Leg dafür eine neue Regel an.",
  forwardNotAllowed: (p) =>
    `${p.address ?? "Diese Adresse"} ist in Gmail noch keine bestätigte Weiterleitungsadresse. Füg sie zuerst in den Gmail-Einstellungen hinzu und bestätige sie.`,
  filterNeedsCondition: () => "Ein Filter braucht mindestens eine Bedingung.",
  filterNeedsAction: () => "Ein Filter muss etwas tun.",
  contactsAccessNeeded: () =>
    "Dieses Konto hat den Zugriff auf seine Kontakte noch nicht erlaubt.",
  contactChanged: () =>
    "Dieser Kontakt wurde inzwischen woanders geändert. Er wird jetzt so angezeigt, wie er ist; versuch es noch einmal.",
  contactGone: () => "Diesen Kontakt gibt es nicht mehr.",
  photoLost: () =>
    "Das frühere Foto konnte nicht geladen werden und lässt sich daher nicht zurückholen.",
  addressBookReadOnly: () =>
    "Kontakte in diesem Adressbuch können nicht geändert werden.",
  contactsLoginRefused: (p) =>
    `${p.service ?? "Der Kontakteserver"} hat die Anmeldung abgelehnt. Richte den Kalender- und Kontakteserver mit dem richtigen Passwort neu ein.`,
  vcardUnreadable: () => "Diese Datei enthält keine Kontakte (vCard).",
};

const en = {
  reasons: enReasons,
  notFound: "This item no longer exists.",
  rateLimited: "The mail provider is busy. Please try again in a moment.",
  offline: "You seem to be offline, or the mail provider can't be reached.",
  unknown: "Something went wrong.",
};

const de: typeof en = {
  reasons: deReasons,
  notFound: "Das gibt es nicht mehr.",
  rateLimited:
    "Der Mail-Anbieter ist gerade ausgelastet. Bitte versuch es gleich noch einmal.",
  offline:
    "Du scheinst offline zu sein, oder der Mail-Anbieter ist nicht erreichbar.",
  unknown: "Etwas ist schiefgelaufen.",
};

export const errors = { en, de };
