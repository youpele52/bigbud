import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";
import { useCallback, useState } from "react";

import type { FileEditDraft } from "./fileEditDrafts";

/** E4d "Reopen with encoding…": the encoding chosen for one file (another file starts fresh). */
export function useFilePreviewEncoding(fileKey: string) {
  const [chosen, setChosen] = useState<{
    readonly fileKey: string;
    readonly encoding: ProjectFileReopenEncoding | undefined;
  } | null>(null);
  const encoding = chosen?.fileKey === fileKey ? chosen.encoding : undefined;
  const reopen = useCallback(
    (next: ProjectFileReopenEncoding | undefined) => setChosen({ fileKey, encoding: next }),
    [fileKey],
  );
  return { encoding, reopen };
}

/**
 * Reopening is blocked while edits are unsaved or the editor is open: the draft was decoded in
 * the current encoding, so a different decode of the same bytes can't be reconciled with it.
 */
export function reopenBlockedReason(draft: FileEditDraft | null, editing: boolean): string | null {
  if (editing) return "Close the editor first: your edits use the current encoding.";
  if (draft && draft.status !== "saved")
    return "Save or discard your edits first: they use the current encoding.";
  return null;
}
