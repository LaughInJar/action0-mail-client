import type { I18n } from "../../i18n/context";
import type { UiStore } from "../../state/uiStore";
import { errorMessage } from "./errorMessage";

/**
 * Says that a step failed that would lose something if it were forgotten,
 * and why. The toast stays and offers to try the step again; failing again
 * shows it again with the new reason.
 */
export function showRetryToast(
  store: UiStore,
  t: I18n,
  error: unknown,
  step: {
    readonly message: (why: string) => string;
    /** What the button says ("Send again"). */
    readonly label: string;
    /** Tries again, and says so itself once it worked. */
    readonly retry: () => Promise<void>;
    /** Undoes what the step belongs to. */
    readonly revert?: () => void;
  },
) {
  store.getState().showToast({
    message: step.message(errorMessage(error, t)),
    tone: "error",
    sticky: true,
    action: {
      label: step.label,
      run: () => {
        step.retry().catch((again: unknown) => {
          showRetryToast(store, t, again, step);
        });
      },
    },
    ...(step.revert ? { revert: step.revert } : {}),
  });
}
