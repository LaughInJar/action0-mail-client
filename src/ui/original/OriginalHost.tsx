import { lazy, Suspense } from "react";
import { useOriginal, useRouter } from "../../state/context";
import { PartBoundary } from "../common/PartBoundary";

// The original's view loads when first opened.
const OriginalView = lazy(() =>
  import("./OriginalView").then((module) => ({
    default: module.OriginalView,
  })),
);

/** Shows a message's original while the URL says it's open. */
export function OriginalHost() {
  const message = useOriginal();
  const router = useRouter();
  if (!message) return null;
  return (
    <PartBoundary place="card" onClose={router.closeOriginal}>
      <Suspense fallback={null}>
        <OriginalView
          key={`${message.accountId}/${message.messageId}`}
          message={message}
          onClose={router.closeOriginal}
        />
      </Suspense>
    </PartBoundary>
  );
}
