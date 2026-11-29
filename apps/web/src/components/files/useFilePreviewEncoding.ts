import type { ProjectFileReopenEncoding } from "@bigbud/contracts/workspace/projectReadPreview";
import { useCallback, useState } from "react";

import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";

import { encodingNeedsAttention } from "./FilePreview.encoding.logic";
import type { FileEditDraft } from "./fileEditDrafts";

export type MenuPoint = { readonly x: number; readonly y: number };

/** E4d "Reopen with encoding…": the encoding chosen for one file (another file starts fresh). */
export function useFilePreviewEncoding(fileKey: string) {
  const [chosen, setChosen] = useState<{
    readonly fileKey: string;
    readonly encoding: ProjectFileReopenEncoding | undefined;
  } | null>(null);
  const encoding = chosen?.fileKey === fileKey ? chosen.encoding : undefined;
  // The choices' open state for this file (another file starts closed): the header status opens
  // them, and so does the context menu, at the point it was opened.
  const [menu, setMenu] = useState<{
    readonly fileKey: string;
    readonly at: MenuPoint | null;
  } | null>(null);
  const menuOpen = menu?.fileKey === fileKey;
  const menuAt = menuOpen ? menu.at : null;
  const setMenuOpen = useCallback(
    (open: boolean) => setMenu((current) => (open ? { fileKey, at: current?.at ?? null } : null)),
    [fileKey],
  );
  const openMenuAt = useCallback((at: MenuPoint) => setMenu({ fileKey, at }), [fileKey]);
  const reopen = useCallback(
    (next: ProjectFileReopenEncoding | undefined) => {
      setMenu(null);
      setChosen({ fileKey, encoding: next });
    },
    [fileKey],
  );
  return { encoding, reopen, menuOpen, menuAt, setMenuOpen, openMenuAt };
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

/**
 * Props for the header's encoding status (`status`) and an unreadable file's button (`menu`),
 * plus `openMenu` for the context menu's "Reopen with encoding…" (only when text was decoded).
 */
export function encodingMenusFor(
  hook: ReturnType<typeof useFilePreviewEncoding>,
  format: ProjectFileTextFormat | null,
  draft: FileEditDraft | null,
  editing: boolean,
  readOnlyReason: string | null | undefined,
) {
  const menu = {
    chosen: hook.encoding,
    blockedReason: reopenBlockedReason(draft, editing),
    onReopen: hook.reopen,
  };
  const status = {
    ...menu,
    attention: encodingNeedsAttention(format, hook.encoding, readOnlyReason),
    open: hook.menuOpen,
    openedAt: hook.menuAt,
    onOpenChange: hook.setMenuOpen,
  };
  // The context menu's "Reopen with encoding…": only for decoded text, and not while blocked.
  const openMenu = format && menu.blockedReason === null ? hook.openMenuAt : undefined;
  return { menu, status, openMenu };
}
