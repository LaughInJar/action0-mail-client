import { useEffect, useRef, useState } from "react";
import { useUi } from "../../state/context";
import { dragsFiles } from "../common/files";
import type { ComposeActions } from "./useComposeActions";

/**
 * Files dropped on the app: they start a new mail (or, while a composer is
 * open, are attached to it; while an event is being written, to that). The
 * browser never opens a dropped file in place of the app. Returns whether to show the "drop to start a mail"
 * overlay (only while no composer is open).
 */
export function useFileDrop(actions: ComposeActions): boolean {
  const composerOpen = useUi((state) => state.composer !== null);
  const eventOpen = useUi((state) => state.eventForm !== null);
  const [dragging, setDragging] = useState(false);
  const attach = useRef(actions.attachFiles);
  useEffect(() => {
    attach.current = actions.attachFiles;
  });

  useEffect(() => {
    let depth = 0;
    const onDragEnter = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      depth++;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (dragsFiles(event)) event.preventDefault();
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
      // The composer and the event editor handle their drops first.
      const handled = event.defaultPrevented;
      event.preventDefault();
      if (!handled) attach.current(Array.from(event.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return dragging && !composerOpen && !eventOpen && actions.canCompose;
}
