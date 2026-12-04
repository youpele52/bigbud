import { useEffect, type RefObject } from "react";

/** Where the read-only view was scrolled when editing started, for the file it belongs to. */
export type EditScrollMark = { key: string; top: number } | null;

/** Puts the read-only view back where it was once editing ends (or the view mode changes). */
export function useRestoreScrollAfterEdit(input: {
  readonly editing: boolean;
  readonly fileKey: string;
  readonly mode: unknown;
  readonly mark: RefObject<EditScrollMark>;
  readonly scrollContainerRef: RefObject<HTMLDivElement | null>;
}): void {
  const { editing, fileKey, mode, mark, scrollContainerRef } = input;
  useEffect(() => {
    if (editing || mark.current?.key !== fileKey) return;
    const frame = requestAnimationFrame(() => {
      const prior = mark.current;
      if (prior?.key === fileKey && scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = prior.top;
        mark.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, fileKey, mode, mark, scrollContainerRef]);
}
