import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import { useLeave } from "../desktop/useLeave";

/** A keychain that doesn't answer yet is asked this often … */
const RETRY_MS = 3000;
/** … and this many times: it starts along with the desktop. */
const RETRIES = 10;

/**
 * Says that the system's keychain is locked or doesn't answer, so the
 * accounts of earlier starts can't sign in, and asks it again on a click
 * (a keychain that's only starting up is asked without one). Once it
 * opens, the interface starts over with every account, without losing
 * mail being written. Meanwhile it stands in for `children`, the bars that
 * offer to reconnect each account; "Continue without" brings them back.
 */
export function KeychainBar({ children }: { children?: ReactNode }) {
  const { vault } = usePlatform();
  const [state, setState] = useState(vault?.state);
  const [skipped, setSkipped] = useState(false);
  const [asking, setAsking] = useState(false);
  const busy = useRef(false);
  const leave = useLeave();
  const k = useT().layout.keychain;

  const unlock = useCallback(
    async (quiet: boolean) => {
      if (!vault || busy.current) return;
      busy.current = true;
      try {
        const next = await vault.unlock(quiet);
        setState(next);
        if (!next.locked && (await leave("reload"))) vault.restart();
      } catch {
        // Still locked: the bar stays.
      } finally {
        busy.current = false;
      }
    },
    [vault, leave],
  );

  const waiting = state?.waiting === true;
  useEffect(() => {
    if (!waiting) return;
    let left = RETRIES;
    const timer = setInterval(() => {
      left -= 1;
      if (left === 0) clearInterval(timer);
      void unlock(true);
    }, RETRY_MS);
    return () => {
      clearInterval(timer);
    };
  }, [waiting, unlock]);

  if (!vault?.state.locked || !state || skipped) return children;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      <span className="min-w-0 flex-1">
        {!state.locked ? k.ready : state.waiting ? k.waiting : k.locked}
      </span>
      <button
        type="button"
        disabled={asking}
        onClick={() => {
          setAsking(true);
          void unlock(false).finally(() => {
            setAsking(false);
          });
        }}
        className="rounded-md bg-amber-600 px-3 py-1 font-medium text-white hover:bg-amber-700 disabled:opacity-60 pointer-coarse:min-h-11"
      >
        {state.locked ? k.retry : k.reload}
      </button>
      {state.locked && (
        <button
          type="button"
          onClick={() => {
            setSkipped(true);
          }}
          className="rounded-md px-3 py-1 hover:bg-amber-100 dark:hover:bg-amber-900 pointer-coarse:min-h-11"
        >
          {k.skip}
        </button>
      )}
    </div>
  );
}
