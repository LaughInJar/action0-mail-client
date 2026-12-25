import { useT } from "../../i18n/context";
import {
  CertificateStep,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  StepFrame,
} from "../accounts/wizardParts";
import type { ConnectQuestion } from "./useCalendarConnect";

/**
 * Asks what `useCalendarConnect` needs to know before the login goes out:
 * trust a certificate, sign in on another domain too, or go without
 * encryption. Cancel comes first: agreeing can't be taken back.
 */
export function ConnectQuestionStep({
  titleId,
  question,
  busy,
  onAgree,
  onDecline,
}: {
  readonly titleId: string;
  readonly question: ConnectQuestion;
  readonly busy: boolean;
  readonly onAgree: () => void;
  readonly onDecline: () => void;
}) {
  const t = useT();
  const s = t.calendar.server;
  if (question.kind === "certificate")
    return (
      <CertificateStep
        titleId={titleId}
        certificate={question.certificate}
        busy={busy}
        onTrust={onAgree}
        onCancel={onDecline}
        error={undefined}
      />
    );
  const texts =
    question.kind === "elsewhere"
      ? {
          title: s.elsewhere.title(question.host),
          text: s.elsewhere.text(question.from, question.host),
          agree: s.elsewhere.agree,
        }
      : {
          title: s.insecure.title,
          text: s.insecure.text(question.host),
          agree: s.insecure.agree,
        };
  return (
    <StepFrame titleId={titleId} title={texts.title} onBack={onDecline}>
      <p className="text-sm">{texts.text}</p>
      <button
        type="button"
        onClick={onDecline}
        className={PRIMARY_BUTTON}
        data-initial-focus=""
      >
        {t.common.cancel}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onAgree}
        className={SECONDARY_BUTTON}
      >
        {busy ? s.connecting : texts.agree}
      </button>
    </StepFrame>
  );
}
