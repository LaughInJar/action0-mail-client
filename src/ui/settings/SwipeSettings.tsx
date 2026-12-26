import { useId } from "react";
import { useT } from "../../i18n/context";
import { useUi } from "../../state/context";
import { SWIPE_ACTIONS } from "../../state/settings";
import {
  ANY_COARSE_POINTER_QUERY,
  useMediaQuery,
} from "../layout/useBreakpoint";

/** What swiping a message row does, per direction. Only where there's a touch screen. */
export function SwipeSettings() {
  const touch = useMediaQuery(ANY_COARSE_POINTER_QUERY);
  const settings = useUi((state) => state.settings);
  const update = useUi((state) => state.updateSettings);
  const id = useId();
  const s = useT().settings;
  if (!touch) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-sm font-medium">{s.swipes}</legend>
      <p className="px-2 text-xs text-zinc-500 dark:text-zinc-400">
        {s.swipesHint}
      </p>
      {(["swipeLeft", "swipeRight"] as const).map((side) => (
        <div
          key={side}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2"
        >
          <label htmlFor={`${id}-${side}`} className="w-24 text-sm">
            {s[side]}
          </label>
          <select
            id={`${id}-${side}`}
            value={settings[side]}
            onChange={(event) => {
              const action = SWIPE_ACTIONS.find(
                (candidate) => candidate === event.target.value,
              );
              if (action) update({ [side]: action });
            }}
            className="max-w-full min-w-0 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950 pointer-coarse:min-h-11"
          >
            {SWIPE_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {s.swipeActions[action]}
              </option>
            ))}
          </select>
        </div>
      ))}
    </fieldset>
  );
}
