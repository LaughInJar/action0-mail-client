import type { ListRow } from "../../data/listRows";
import type { ListSource } from "../../data/unified";
import type { I18n } from "../../i18n/context";
import type { SwipeAction } from "../../state/settings";
import { mailActionItems } from "../actions/mailActionItems";
import type { MailActions } from "../actions/useMailActions";
import type { IconName } from "../common/Icon";
import { belowElement } from "../common/menuPosition";
import { isArchivable, summaryOf } from "./rowActions";

/** The colour of the strip behind a swiped row. */
export type SwipeTone = "green" | "red" | "blue" | "amber" | "violet" | "zinc";

/** What swiping a row to one side does. */
export interface SwipeItem {
  readonly label: string;
  readonly icon: IconName;
  readonly tone: SwipeTone;
  /** The row goes out of the list with it: it slides out instead of springing back. */
  readonly leaves: boolean;
  /** Runs it; menus open at `row`. */
  readonly run: (row: HTMLElement) => void;
}

/**
 * What a swipe does with a row in this list, with the same actions as its
 * context menu; undefined if it doesn't apply (the row then doesn't move):
 * archiving mail that isn't in the Inbox, for example. Delete means what
 * the key means: inside Trash it restores.
 */
export function swipeItem(
  choice: SwipeAction,
  row: ListRow,
  actions: MailActions,
  source: ListSource | undefined,
  t: I18n,
): SwipeItem | undefined {
  if (choice === "none") return undefined;
  const label = t.list.swipe;
  const keys = [row.key];

  if (choice === "trash") {
    if (!actions.canTrash) return undefined;
    const restoring = actions.view === "trash";
    return {
      label: restoring ? label.restore : label.trash,
      icon: restoring ? "inbox" : "trash",
      tone: restoring ? "green" : "red",
      leaves: actions.leavesList("trash", row.key),
      run: () => {
        actions.trash(keys);
      },
    };
  }

  const message = summaryOf(row);
  const item = mailActionItems(
    actions,
    {
      keys,
      message,
      accountId: row.accountId,
      archivable: isArchivable(row, source),
    },
    t.actions,
  ).find((candidate) => candidate.id === choice);
  if (!item || item.disabled) return undefined;
  const { icon, run } = item;
  switch (choice) {
    case "archive":
      return {
        label: label.archive,
        icon,
        tone: "green",
        leaves: actions.leavesList("archive", row.key),
        run,
      };
    case "read":
      return {
        label: message.flags.seen ? label.unread : label.read,
        icon,
        tone: "blue",
        leaves: false,
        run,
      };
    case "star":
      return {
        label: message.flags.flagged ? label.unstar : label.star,
        icon,
        tone: "amber",
        leaves: message.flags.flagged && actions.leavesList("unstar", row.key),
        run,
      };
    case "snooze":
      return {
        label: label.snooze,
        icon,
        tone: "violet",
        leaves: false,
        run: (element) => {
          actions.requestSnooze(belowElement(element), keys);
        },
      };
    case "move":
      return { label: label.move, icon, tone: "zinc", leaves: false, run };
  }
}
