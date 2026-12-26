import { useId, useState } from "react";
import { useT } from "../../i18n/context";
import { usePlatform } from "../../platform/context";
import type {
  AvailableRelease,
  MobileControls,
  WidgetKind,
} from "../../platform/types";
import { usePresentWidgets } from "../android/usePresentWidgets";
import { errorMessage } from "../common/errorMessage";
import { SettingsSection } from "./controls";

const BUTTON =
  "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:hover:bg-zinc-800 pointer-coarse:min-h-11";

/** Settings of the Android app: its version, newer releases and the home screen widgets. */
export function AndroidSettings({
  id,
  mobile,
}: {
  id: string;
  mobile: MobileControls;
}) {
  const t = useT();
  const a = t.android;
  const { openExternal } = usePlatform();
  const [state, setState] = useState<
    | { kind: "idle" | "checking" | "current" }
    | { kind: "found"; release: AvailableRelease }
    | { kind: "failed"; message: string }
  >({ kind: "idle" });

  return (
    <SettingsSection id={id} title={t.desktop.section}>
      <div className="space-y-1.5 px-2">
        <p className="text-sm">{a.version(mobile.version)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={BUTTON}
            disabled={state.kind === "checking"}
            onClick={() => {
              if (state.kind === "found") {
                openExternal(state.release.url);
                return;
              }
              setState({ kind: "checking" });
              mobile.checkForUpdate().then(
                (release) => {
                  setState(
                    release ? { kind: "found", release } : { kind: "current" },
                  );
                },
                (error: unknown) => {
                  setState({
                    kind: "failed",
                    message: a.checkFailed(errorMessage(error, t)),
                  });
                },
              );
            }}
          >
            {state.kind === "found"
              ? a.download
              : state.kind === "checking"
                ? a.checking
                : a.checkForUpdates}
          </button>
          <span
            role="status"
            className="text-xs text-zinc-600 dark:text-zinc-400"
          >
            {state.kind === "current" && a.upToDate}
            {state.kind === "found" &&
              a.releaseAvailable(state.release.version)}
            {state.kind === "failed" && state.message}
          </span>
        </div>
      </div>
      <WidgetSettings mobile={mobile} />
    </SettingsSection>
  );
}

/** Puts widgets on the home screen, where the launcher lets apps offer them. */
function WidgetSettings({ mobile }: { mobile: MobileControls }) {
  const a = useT().android;
  const { widgets } = mobile;
  const canPin = usePresentWidgets(widgets)?.canPin === true;
  const id = useId();
  const add = (kind: WidgetKind) => () => {
    widgets.pin(kind).catch(() => undefined);
  };
  return (
    <div role="group" aria-labelledby={id} className="space-y-1.5 px-2 pt-4">
      <h4 id={id} className="text-sm font-medium">
        {a.widgets}
      </h4>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">
        {a.widgetsHint}
      </p>
      {canPin && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} onClick={add("mail")}>
            {a.addInboxWidget}
          </button>
          <button type="button" className={BUTTON} onClick={add("agenda")}>
            {a.addAgendaWidget}
          </button>
        </div>
      )}
    </div>
  );
}
