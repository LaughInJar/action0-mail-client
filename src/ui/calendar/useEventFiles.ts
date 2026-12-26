import { useEffect, useRef, useState, type RefObject } from "react";
import {
  filesSize,
  type DraftFile,
  type EventAttachments,
} from "../../core/calendar";
import type { I18n } from "../../i18n/context";
import { useUiStore } from "../../state/context";
import { dragsFiles, megabytes } from "../common/files";

/** Why an event can't have these files; `null` if it can. */
export function filesProblem(
  files: readonly DraftFile[],
  { maxBytes, maxFiles }: EventAttachments,
  t: I18n,
): string | null {
  const bytes = filesSize(files);
  if (bytes > maxBytes)
    return t.calendar.files.tooBig(
      megabytes(bytes, t.locale),
      megabytes(maxBytes, t.locale),
    );
  return maxFiles !== undefined && files.length > maxFiles
    ? t.calendar.files.tooMany(maxFiles)
    : null;
}

/** Files the user chose, as new attachments of an event. */
export function draftFiles(files: readonly File[]): readonly DraftFile[] {
  return files.map((file) => ({
    id: crypto.randomUUID(),
    name: file.name || "attachment",
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    content: file,
  }));
}

/**
 * Files dropped while an event is being written: on the editor (`root`), or
 * anywhere else in the app unless a mail is open there too, whose files
 * those are. Returns whether files are being dragged over.
 */
export function useEventFileDrop(
  root: RefObject<HTMLElement | null>,
  onFiles: ((files: readonly File[]) => void) | undefined,
): boolean {
  const store = useUiStore();
  const [dragging, setDragging] = useState(false);
  const add = useRef(onFiles);
  useEffect(() => {
    add.current = onFiles;
  });
  useEffect(() => {
    let depth = 0;
    const onDragEnter = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      depth++;
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      depth = 0;
      setDragging(false);
      const inside =
        event.target instanceof Node && root.current?.contains(event.target);
      if (!add.current || (!inside && store.getState().composer)) return;
      // Before the text field, or a new mail, takes them.
      event.preventDefault();
      add.current(Array.from(event.dataTransfer?.files ?? []));
    };
    const capture = { capture: true };
    window.addEventListener("dragenter", onDragEnter, capture);
    window.addEventListener("dragleave", onDragLeave, capture);
    window.addEventListener("drop", onDrop, capture);
    return () => {
      window.removeEventListener("dragenter", onDragEnter, capture);
      window.removeEventListener("dragleave", onDragLeave, capture);
      window.removeEventListener("drop", onDrop, capture);
    };
  }, [root, store]);
  return dragging && onFiles !== undefined;
}
