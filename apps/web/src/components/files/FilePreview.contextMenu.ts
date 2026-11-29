import {
  isRemoteExecutionTargetId,
  type ContextMenuItem,
  type ExecutionTargetId,
} from "@bigbud/contracts";

import { copyTextToClipboard } from "~/lib/clipboard/copyText";
import { openPathInPreferredApp } from "~/models/editor/fileOpen.models";
import { ensureNativeApi } from "~/rpc/nativeApi";
import { createSharedFileActionItems, type SharedFileActionId } from "./FileActionsMenu.shared";

export type FilePreviewContextMenuAction =
  | "copy-selected-text"
  | "annotate-selection"
  | "reopen-with-encoding"
  | SharedFileActionId;

interface CreateFilePreviewContextMenuItemsInput {
  readonly hasSelectedText: boolean;
  readonly canSelectAll: boolean;
  readonly canAnnotateSelection: boolean;
  /** False for remote files: their absolute path only exists on the remote host. */
  readonly canOpenExternally?: boolean | undefined;
  /** A text file: "Reopen with encoding…" opens the header's encoding choices. */
  readonly canReopenWithEncoding?: boolean | undefined;
}

interface RunFilePreviewContextMenuActionInput {
  readonly action: FilePreviewContextMenuAction | null;
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly selectedText: string;
  readonly onAnnotateSelection?: (() => void) | undefined;
  readonly onSelectAll?: (() => void) | undefined;
  readonly onReopenWithEncoding?: ((at: { x: number; y: number }) => void) | undefined;
  /** Where the context menu opened; the encoding choices open there too. */
  readonly position?: { x: number; y: number } | undefined;
}

interface ShowFilePreviewContextMenuInput {
  readonly position: { x: number; y: number };
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly selectedText: string;
  readonly canSelectAll: boolean;
  /** The target the file is on; remote files never open in an app on this computer. */
  readonly executionTargetId?: ExecutionTargetId | null | undefined;
  readonly onAnnotateSelection?: (() => void) | undefined;
  readonly onSelectAll?: (() => void) | undefined;
  readonly onReopenWithEncoding?: ((at: { x: number; y: number }) => void) | undefined;
}

export function createFilePreviewContextMenuItems(
  input: CreateFilePreviewContextMenuItemsInput,
): ReadonlyArray<ContextMenuItem<FilePreviewContextMenuAction>> {
  return [
    ...(input.hasSelectedText ? [{ id: "copy-selected-text" as const, label: "Copy" }] : []),
    ...createSharedFileActionItems({
      canSelectAll: input.canSelectAll,
      canOpenExternally: input.canOpenExternally ?? true,
      canCopyRelativePath: true,
      canCopyPath: true,
    }),
    ...(input.canAnnotateSelection
      ? [{ id: "annotate-selection" as const, label: "Annotate selection" }]
      : []),
    ...(input.canReopenWithEncoding
      ? [{ id: "reopen-with-encoding" as const, label: "Reopen with encoding…" }]
      : []),
  ];
}

export function selectElementContents(element: HTMLElement | null): void {
  if (!element) {
    return;
  }

  const selection = window.getSelection();
  if (!selection) {
    return;
  }

  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

export async function runFilePreviewContextMenuAction(
  input: RunFilePreviewContextMenuActionInput,
): Promise<void> {
  if (!input.action) {
    return;
  }

  if (input.action === "copy-selected-text") {
    await copyTextToClipboard(input.selectedText);
    return;
  }

  if (input.action === "select-all") {
    input.onSelectAll?.();
    return;
  }

  if (input.action === "annotate-selection") {
    input.onAnnotateSelection?.();
    return;
  }

  if (input.action === "reopen-with-encoding") {
    input.onReopenWithEncoding?.(input.position ?? { x: 0, y: 0 });
    return;
  }

  if (input.action === "open-externally") {
    await openPathInPreferredApp(ensureNativeApi(), input.absolutePath);
    return;
  }

  if (input.action === "copy-relative-path") {
    await copyTextToClipboard(input.relativePath);
    return;
  }

  if (input.action === "copy-path") {
    await copyTextToClipboard(input.absolutePath);
    return;
  }

  await copyTextToClipboard(input.absolutePath);
}

export async function showFilePreviewContextMenu(
  input: ShowFilePreviewContextMenuInput,
): Promise<void> {
  const action = await ensureNativeApi().contextMenu.show(
    createFilePreviewContextMenuItems({
      hasSelectedText: input.selectedText.length > 0,
      canSelectAll: input.canSelectAll,
      canAnnotateSelection: Boolean(input.onAnnotateSelection),
      canOpenExternally: !isRemoteExecutionTargetId(input.executionTargetId),
      canReopenWithEncoding: Boolean(input.onReopenWithEncoding),
    }),
    input.position,
  );

  await runFilePreviewContextMenuAction({
    action,
    absolutePath: input.absolutePath,
    relativePath: input.relativePath,
    selectedText: input.selectedText,
    onAnnotateSelection: input.onAnnotateSelection,
    onSelectAll: input.onSelectAll,
    onReopenWithEncoding: input.onReopenWithEncoding,
    position: input.position,
  });
}
