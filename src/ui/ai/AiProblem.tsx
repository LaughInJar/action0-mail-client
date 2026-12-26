import type { AiServiceConfig } from "../../ai/types";
import { useT } from "../../i18n/context";
import { useRouter } from "../../state/context";
import { openAiSettings } from "./aiSettingsLink";
import { aiErrorText, needsSettings } from "./useAi";

/** Why the AI didn't answer (or not to the end), with the way to Settings where that helps. */
export function AiProblem({
  error,
  service,
  before,
  after,
}: {
  readonly error: unknown;
  readonly service: AiServiceConfig;
  /** Said first, e.g. what couldn't be loaded. */
  readonly before?: string;
  /** Said last, e.g. what became of the text. */
  readonly after?: string;
}) {
  const t = useT();
  const router = useRouter();
  return (
    <p role="alert" className="text-sm text-red-700 dark:text-red-400">
      {[before, aiErrorText(error, service, t), after]
        .filter(Boolean)
        .join(" ")}{" "}
      {needsSettings(error) && (
        <button
          type="button"
          onClick={() => {
            openAiSettings(router);
          }}
          className="font-medium underline"
        >
          {t.ai.openSettings}
        </button>
      )}
    </p>
  );
}
