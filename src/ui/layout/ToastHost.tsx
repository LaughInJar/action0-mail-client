import { useEffect } from "react";
import { useUi } from "../../state/context";
import { Icon } from "../common/Icon";
import { useT } from "../../i18n/context";

/** How long a toast stays visible. */
export const TOAST_DURATION_MS = 8000;

/** Shows the current toast at the bottom of the screen, with Undo if possible. */
export function ToastHost({ onUndo }: { onUndo: () => void }) {
  const toast = useUi((state) => state.toast);
  const t = useT();
  const dismissToast = useUi((state) => state.dismissToast);

  useEffect(() => {
    if (!toast || toast.sticky) return;
    const timer = setTimeout(() => {
      dismissToast(toast.id);
    }, TOAST_DURATION_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [toast, dismissToast]);

  const undoable = toast?.undo ?? toast?.restoreDraft ?? toast?.revert;
  // Two buttons leave no room for the text beside them on phones.
  const stacked = toast?.action && undoable;

  // The live region stays mounted so screen readers announce new toasts.
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-[max(1rem,var(--safe-bottom))]"
    >
      {toast && (
        <div
          className={`pointer-events-auto flex max-w-full items-center gap-3 rounded-lg py-2 pr-2 pl-4 text-sm shadow-lg ${stacked ? "max-sm:flex-wrap max-sm:justify-end max-sm:gap-y-0" : ""} ${
            toast.tone === "error"
              ? "bg-red-700 text-white"
              : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
          }`}
        >
          <span className={`min-w-0 ${stacked ? "max-sm:basis-full" : ""}`}>
            {toast.message}
          </span>
          {toast.link && (
            <a
              href={toast.link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 rounded px-2 py-1 font-semibold underline-offset-2 hover:bg-white/15 hover:underline dark:hover:bg-black/10 pointer-coarse:min-h-11"
            >
              {toast.link.label}
            </a>
          )}
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                dismissToast(toast.id);
                toast.action?.run();
              }}
              className="shrink-0 rounded px-2 py-1 font-semibold hover:bg-white/15 dark:hover:bg-black/10 pointer-coarse:min-h-11"
            >
              {toast.action.label}
            </button>
          )}
          {undoable && (
            <button
              type="button"
              onClick={onUndo}
              className="rounded px-2 py-1 font-semibold hover:bg-white/15 dark:hover:bg-black/10 pointer-coarse:min-h-11"
            >
              {t.common.undo}{" "}
              <kbd className="ml-0.5 font-sans text-xs opacity-70 pointer-coarse:hidden">
                z
              </kbd>
            </button>
          )}
          <button
            type="button"
            aria-label={t.common.dismiss}
            onClick={() => {
              dismissToast(toast.id);
            }}
            className="grid size-7 place-items-center rounded hover:bg-white/15 dark:hover:bg-black/10 pointer-coarse:size-11"
          >
            <Icon name="x" className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
