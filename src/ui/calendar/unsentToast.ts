import type { UnsentMail } from "../../core/calendar";
import type { I18n } from "../../i18n/context";
import type { UiStore } from "../../state/uiStore";
import { errorMessage } from "../common/errorMessage";

/**
 * Says that a change was saved while the mails about it couldn't be sent,
 * and why. The toast stays and offers to send them again (with the change's
 * undo, if it has one).
 */
export function showUnsentToast(
  store: UiStore,
  t: I18n,
  unsent: UnsentMail,
  texts: {
    readonly message: (why: string) => string;
    /** Said once they're out. */
    readonly sent: string;
    readonly revert?: () => void;
  },
) {
  store.getState().showToast({
    message: texts.message(errorMessage(unsent.error, t)),
    tone: "error",
    sticky: true,
    action: {
      label: t.calendar.sendAgain,
      run: () => {
        unsent.resend().then(
          () => {
            store.getState().showToast({ message: texts.sent, tone: "info" });
          },
          (error: unknown) => {
            showUnsentToast(store, t, { ...unsent, error }, texts);
          },
        );
      },
    },
    ...(texts.revert ? { revert: texts.revert } : {}),
  });
}
