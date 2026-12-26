import { useRef, useState } from "react";
import type { DraftFile, EventAttachments } from "../../core/calendar";
import { useT } from "../../i18n/context";
import { AttachedFiles } from "../common/AttachedFiles";
import { errorMessage } from "../common/errorMessage";
import { Icon } from "../common/Icon";

/**
 * The event editor's files: those it has, new ones, and what the user has
 * to know or allow first (Google keeps them in Drive, where the guests can
 * read them).
 */
export function EventFilesField({
  attachments,
  files,
  hasGuests,
  needsAccess,
  problem,
  onAdd,
  onChange,
}: {
  attachments: EventAttachments;
  files: readonly DraftFile[];
  hasGuests: boolean;
  /** New files can only be saved once the user allows it. */
  needsAccess: boolean;
  /** Why files weren't added, or don't fit. */
  problem: string | null;
  onAdd: (files: readonly File[]) => void;
  onChange: (files: readonly DraftFile[]) => void;
}) {
  const t = useT();
  const c = t.calendar.files;
  const input = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const added = files.some((file) => file.content !== undefined);
  return (
    <>
      <AttachedFiles
        files={files}
        onRemove={(id) => {
          onChange(files.filter((file) => file.id !== id));
        }}
      />
      {files.some((file) => file.fixed) && (
        <p className="text-xs text-zinc-500">{c.fixed}</p>
      )}
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex items-center gap-1 rounded-md px-1 py-1 text-blue-700 hover:underline dark:text-blue-300 pointer-coarse:min-h-11"
      >
        <Icon name="plus" className="size-3.5" />
        {c.add}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          onAdd(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      {problem && (
        <p role="alert" className="text-red-700 dark:text-red-400">
          {problem}
        </p>
      )}
      {added && needsAccess ? (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
        >
          <p>{c.driveNeeded}</p>
          {refused && <p className="mt-1 font-medium">{refused}</p>}
          <button
            type="button"
            onClick={() => {
              setRefused(null);
              // Straight from the click, or the popup is blocked.
              attachments.requestAccess?.().catch((error: unknown) => {
                setRefused(errorMessage(error, t));
              });
            }}
            className="mt-2 rounded-md bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700 pointer-coarse:min-h-11"
          >
            {c.allowDrive}
          </button>
        </div>
      ) : (
        added &&
        attachments.inDrive && (
          <p className="text-xs text-zinc-500">
            {hasGuests ? c.inDriveShared : c.inDrive}
          </p>
        )
      )}
    </>
  );
}
