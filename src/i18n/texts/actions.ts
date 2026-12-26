const en = {
  archived: (what: string) => `Archived ${what}`,
  couldntArchive: "Couldn’t archive",
  notInInbox: "Not in the Inbox, nothing to archive.",
  snoozed: (what: string, when: string) => `Snoozed ${what} until ${when}`,
  couldntSnooze: "Couldn’t snooze",
  unsnoozed: (what: string) => `${what} back in the Inbox`,
  couldntUnsnooze: "Couldn’t unsnooze",
  notSnoozed: "Not snoozed.",
  snoozeButton: "Snooze (h)",
  unsnoozeButton: "Unsnooze",
  // Outlook's Focused Inbox.
  moveToOther: "Move to Other",
  moveToFocused: "Move to Focused",
  alwaysOther: "Always move to Other",
  alwaysFocused: "Always move to Focused",
  oneAccountOnly:
    "Moving and labels work within one account: select messages of one account.",
  marked: (what: string, read: boolean) =>
    `Marked ${what} as ${read ? "read" : "unread"}`,
  couldntMark: (read: boolean) =>
    `Couldn’t mark as ${read ? "read" : "unread"}`,
  starred: (what: string, starred: boolean) =>
    `${starred ? "Starred" : "Unstarred"} ${what}`,
  couldntStar: (starred: boolean) => `Couldn’t ${starred ? "star" : "unstar"}`,
  movedToTrash: (what: string) => `Moved ${what} to Trash`,
  couldntTrash: "Couldn’t move to Trash",
  reportedSpam: (what: string) => `Reported ${what} as spam`,
  couldntReportSpam: "Couldn’t report spam",
  moved: (what: string, where: string) => `Moved ${what} to ${where}`,
  couldntMove: "Couldn’t move",
  alreadyIn: (where: string) => `Already in ${where}.`,
  theMailbox: "the mailbox",
  labelAdded: (label: string, what: string) =>
    `Added label ${label} to ${what}`,
  labelRemoved: (label: string, what: string) =>
    `Removed label ${label} from ${what}`,
  labelsChanged: (what: string) => `Changed labels of ${what}`,
  couldntChangeLabels: "Couldn’t change labels",
  categoryAdded: (category: string, what: string) =>
    `Added category ${category} to ${what}`,
  categoryRemoved: (category: string, what: string) =>
    `Removed category ${category} from ${what}`,
  categoriesChanged: (what: string) => `Changed categories of ${what}`,
  couldntChangeCategories: "Couldn’t change categories",
  restored: (what: string) => `Restored ${what}`,
  couldntRestore: "Couldn’t restore",
  notSpamMoved: (what: string) => `Not spam: moved ${what} to the Inbox`,
  couldntNotSpam: "Couldn’t mark as not spam",
  deleteForeverTitle: (what: string) => `Delete ${what} forever?`,
  cantBeUndone: "This can’t be undone.",
  deleteForeverOnlyIn: (where: string) =>
    `Only what’s in ${where} is deleted; other messages of the conversation stay. This can’t be undone.`,
  deleteForever: "Delete forever",
  deletedForever: (what: string) => `Deleted ${what} forever`,
  couldntDelete: "Couldn’t delete",
  emptyTitle: (where: string) => `Empty ${where}?`,
  /** `folders`: how many folders in it go too. */
  emptyMessage: (where: string, folders: number) =>
    `Every message in ${where}${
      folders === 0
        ? ""
        : folders === 1
          ? " and the folder in it, with everything inside,"
          : ` and the ${String(folders)} folders in it, with everything inside,`
    } will be deleted forever. This can’t be undone.`,
  empty: (where: string) => `Empty ${where}`,
  emptied: (where: string, what: string) => `Emptied ${where} (${what})`,
  folders: (n: number) => (n === 1 ? "1 folder" : `${String(n)} folders`),
  couldntEmpty: (where: string) => `Couldn’t empty ${where}`,
  couldntUndo: "Couldn’t undo",
  // Buttons (with their shortcut).
  markReadButton: "Mark as read (Shift+I)",
  markUnreadButton: "Mark as unread (Shift+U)",
  restoreButton: "Restore (Delete)",
  notSpamButton: "Not spam (Shift+S)",
  deleteForeverButton: "Delete forever (Shift+Delete)",
  archiveButton: "Archive (a)",
  notInInboxButton: "Not in the Inbox",
  trashButton: "Move to Trash (Delete)",
  spamButton: "Report spam (Shift+S)",
  moveButton: "Move to… (v)",
  labelsButton: "Labels… (l)",
  categoriesButton: "Categories… (l)",
  starButton: "Star (s)",
  unstarButton: "Unstar (s)",
  starOrUnstarButton: "Star or unstar (s)",
  replyButton: "Reply (r)",
  replyAllButton: "Reply all (Shift+R)",
  forwardButton: "Forward (f)",
  editDraftButton: "Edit draft",
};

const de: typeof en = {
  archived: (what) => `${what} archiviert`,
  couldntArchive: "Archivieren fehlgeschlagen",
  notInInbox: "Nicht im Posteingang, nichts zu archivieren.",
  snoozed: (what, when) => `${what} zurückgestellt bis ${when}`,
  couldntSnooze: "Zurückstellen fehlgeschlagen",
  unsnoozed: (what) => `${what} wieder im Posteingang`,
  couldntUnsnooze: "Zurückholen fehlgeschlagen",
  notSnoozed: "Nicht zurückgestellt.",
  snoozeButton: "Zurückstellen (h)",
  unsnoozeButton: "Zurückholen",
  moveToOther: "In „Sonstige“ verschieben",
  moveToFocused: "In „Relevant“ verschieben",
  alwaysOther: "Immer in „Sonstige“ verschieben",
  alwaysFocused: "Immer in „Relevant“ verschieben",
  oneAccountOnly:
    "Verschieben und Labels gehen nur innerhalb eines Kontos: Wähle Nachrichten aus einem Konto.",
  marked: (what, read) =>
    `${what} als ${read ? "gelesen" : "ungelesen"} markiert`,
  couldntMark: (read) =>
    `Markieren als ${read ? "gelesen" : "ungelesen"} fehlgeschlagen`,
  starred: (what, starred) =>
    starred ? `${what} mit Stern markiert` : `Stern von ${what} entfernt`,
  couldntStar: (starred) =>
    starred ? "Stern setzen fehlgeschlagen" : "Stern entfernen fehlgeschlagen",
  movedToTrash: (what) => `${what} in den Papierkorb verschoben`,
  couldntTrash: "Verschieben in den Papierkorb fehlgeschlagen",
  reportedSpam: (what) => `${what} als Spam gemeldet`,
  couldntReportSpam: "Melden als Spam fehlgeschlagen",
  moved: (what, where) => `${what} nach „${where}“ verschoben`,
  couldntMove: "Verschieben fehlgeschlagen",
  alreadyIn: (where) => `Schon in „${where}“.`,
  theMailbox: "den Ordner",
  labelAdded: (label, what) => `Label „${label}“ zu ${what} hinzugefügt`,
  labelRemoved: (label, what) => `Label „${label}“ von ${what} entfernt`,
  labelsChanged: (what) => `Labels von ${what} geändert`,
  couldntChangeLabels: "Ändern der Labels fehlgeschlagen",
  categoryAdded: (category, what) =>
    `Kategorie „${category}“ zu ${what} hinzugefügt`,
  categoryRemoved: (category, what) =>
    `Kategorie „${category}“ von ${what} entfernt`,
  categoriesChanged: (what) => `Kategorien von ${what} geändert`,
  couldntChangeCategories: "Ändern der Kategorien fehlgeschlagen",
  restored: (what) => `${what} wiederhergestellt`,
  couldntRestore: "Wiederherstellen fehlgeschlagen",
  notSpamMoved: (what) => `Kein Spam: ${what} in den Posteingang verschoben`,
  couldntNotSpam: "Markieren als „Kein Spam“ fehlgeschlagen",
  deleteForeverTitle: (what) => `${what} endgültig löschen?`,
  cantBeUndone: "Das lässt sich nicht rückgängig machen.",
  deleteForeverOnlyIn: (where) =>
    `Gelöscht wird nur, was in „${where}“ liegt; andere Nachrichten der Konversation bleiben. Das lässt sich nicht rückgängig machen.`,
  deleteForever: "Endgültig löschen",
  deletedForever: (what) => `${what} endgültig gelöscht`,
  couldntDelete: "Löschen fehlgeschlagen",
  emptyTitle: (where) => `${where} leeren?`,
  emptyMessage: (where, folders) =>
    `Alle Nachrichten in ${where}${
      folders === 0
        ? ""
        : folders === 1
          ? " und der Ordner darin samt Inhalt"
          : ` und die ${String(folders)} Ordner darin samt Inhalt`
    } werden endgültig gelöscht. Das lässt sich nicht rückgängig machen.`,
  empty: (where) => `${where} leeren`,
  emptied: (where, what) => `${where} geleert (${what})`,
  folders: (n) => `${String(n)} Ordner`,
  couldntEmpty: (where) => `${where} leeren fehlgeschlagen`,
  couldntUndo: "Rückgängig machen fehlgeschlagen",
  markReadButton: "Als gelesen markieren (Umschalt+I)",
  markUnreadButton: "Als ungelesen markieren (Umschalt+U)",
  restoreButton: "Wiederherstellen (Entf)",
  notSpamButton: "Kein Spam (Umschalt+S)",
  deleteForeverButton: "Endgültig löschen (Umschalt+Entf)",
  archiveButton: "Archivieren (a)",
  notInInboxButton: "Nicht im Posteingang",
  trashButton: "In den Papierkorb (Entf)",
  spamButton: "Als Spam melden (Umschalt+S)",
  moveButton: "Verschieben nach … (v)",
  labelsButton: "Labels … (l)",
  categoriesButton: "Kategorien … (l)",
  starButton: "Mit Stern markieren (s)",
  unstarButton: "Stern entfernen (s)",
  starOrUnstarButton: "Stern setzen oder entfernen (s)",
  replyButton: "Antworten (r)",
  replyAllButton: "Allen antworten (Umschalt+R)",
  forwardButton: "Weiterleiten (f)",
  editDraftButton: "Entwurf bearbeiten",
};

export const actions = { en, de };
