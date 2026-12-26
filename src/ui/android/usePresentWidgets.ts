import { useEffect, useState } from "react";
import type { WidgetControls, WidgetsPresent } from "../../platform/types";

/**
 * Which home screen widgets there are, `null` until known. Follows the
 * launcher; looked up again when the app comes back to the front.
 */
export function usePresentWidgets(
  widgets: WidgetControls,
): WidgetsPresent | null {
  const [present, setPresent] = useState<WidgetsPresent | null>(null);
  useEffect(() => {
    let stopped = false;
    const look = () => {
      widgets.present().then(
        (found) => {
          if (!stopped) setPresent(found);
        },
        () => undefined,
      );
    };
    const onVisibility = () => {
      if (!document.hidden) look();
    };
    look();
    const stop = widgets.onChange(look);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [widgets]);
  return present;
}
