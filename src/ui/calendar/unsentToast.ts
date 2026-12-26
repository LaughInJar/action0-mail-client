import type { UnsentMail } from "../../core/calendar";
import type { I18n } from "../../i18n/context";
import type { UiStore } from "../../state/uiStore";
import { showRetryToast } from "../common/retryToast";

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
  showRetryToast(store, t, unsent.error, {
    message: texts.message,
    label: t.calendar.sendAgain,
    retry: async () => {
      await unsent.resend();
      store.getState().showToast({ message: texts.sent, tone: "info" });
    },
    ...(texts.revert ? { revert: texts.revert } : {}),
  });
}
