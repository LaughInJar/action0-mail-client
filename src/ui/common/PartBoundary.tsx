import { Component, useState, type ReactNode } from "react";
import { useT } from "../../i18n/context";
import { useLeave } from "../desktop/useLeave";
import { QuestionHost } from "./QuestionDialog";

/** Props of {@link PartBoundary}. */
export interface PartBoundaryProps {
  readonly children: ReactNode;
  /**
   * Where the message stands: in the part's place, in a card over the app
   * (dialogs, the composer), or on the whole page.
   */
  readonly place?: "pane" | "card" | "page";
  /** What the part shows: when it changes, the part gets another try. */
  readonly shows?: string | undefined;
  /** Closes the part (a pane: back to the mail); without it, the message can't be closed either. */
  readonly onClose?: () => void;
}

interface State {
  readonly error?: unknown;
  readonly shows?: string | undefined;
}

/**
 * Keeps an error in one part of the app from taking the rest down: shows a
 * message with "Reload" in its place. That's also what a part does whose
 * files can't be loaded any more (offline, or replaced by a new version).
 */
export class PartBoundary extends Component<PartBoundaryProps, State> {
  constructor(props: PartBoundaryProps) {
    super(props);
    this.state = { shows: props.shows };
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error ?? new Error("?") };
  }

  static getDerivedStateFromProps(
    { shows }: PartBoundaryProps,
    state: State,
  ): State | null {
    return shows === state.shows ? null : { error: undefined, shows };
  }

  override render() {
    const { children, place = "pane", onClose } = this.props;
    const { error } = this.state;
    if (error === undefined) return children;
    return (
      <PartFailed
        error={error}
        place={place}
        onClose={
          onClose &&
          (() => {
            onClose();
            this.setState({ error: undefined });
          })
        }
      />
    );
  }
}

const PLACES = {
  pane: "grid h-full min-h-0 flex-1 place-items-center p-6",
  card: "fixed inset-x-4 bottom-[calc(1rem+var(--safe-bottom))] z-50 mx-auto max-w-md rounded-xl border border-zinc-200 bg-white p-5 shadow-2xl sm:right-4 sm:left-auto dark:border-zinc-700 dark:bg-zinc-900",
  page: "grid min-h-dvh place-items-center bg-zinc-50 p-6 dark:bg-zinc-950",
} as const;

function PartFailed({
  error,
  place,
  onClose,
}: {
  readonly error: unknown;
  readonly place: keyof typeof PLACES;
  readonly onClose: (() => void) | undefined;
}) {
  const t = useT();
  const f = t.layout.failed;
  const leave = useLeave();
  const [busy, setBusy] = useState(false);

  // Mail being written is saved first, or the user decides.
  const reload = (start: boolean) => {
    setBusy(true);
    leave("reload")
      .catch(() => true)
      .then((may) => {
        setBusy(false);
        if (!may) return;
        // What's in the address may be what fails.
        if (start) window.history.replaceState(null, "", "/");
        window.location.reload();
      })
      .catch(() => undefined);
  };

  return (
    <div className={PLACES[place]}>
      <div role="alert" className="max-w-md space-y-3 text-sm">
        <p className="font-medium">{place === "page" ? f.app : f.part}</p>
        <p className="break-words text-zinc-600 dark:text-zinc-400">
          {f.reason(error instanceof Error ? error.message : String(error))}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              reload(false);
            }}
            className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-60 pointer-coarse:min-h-11"
          >
            {f.reload}
          </button>
          {place === "page" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reload(true);
              }}
              className="rounded-md border border-zinc-300 px-3 py-1.5 hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
            >
              {f.startOver}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 pointer-coarse:min-h-11"
            >
              {place === "pane" ? f.toMail : t.common.close}
            </button>
          )}
        </div>
      </div>
      {/* The app's own is gone with the app. */}
      {place === "page" && <QuestionHost />}
    </div>
  );
}
