import type { Terminal } from "@xterm/xterm";
import type { MutableRefObject, RefObject } from "react";

import type { TerminalContextSelection } from "~/lib/terminalContext";
import { readNativeApi } from "../../rpc/nativeApi";
import {
  getTerminalSelectionRect,
  resolveTerminalSelectionActionPosition,
} from "./ThreadTerminalDrawer.logic";

interface SelectionActionStateRefs {
  readonly selectionActionRequestIdRef: MutableRefObject<number>;
  readonly selectionActionTimerRef: MutableRefObject<number | null>;
}

interface TerminalSelectionRefs extends SelectionActionStateRefs {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly terminalRef: MutableRefObject<Terminal | null>;
  readonly selectionPointerRef: MutableRefObject<{ x: number; y: number } | null>;
  readonly selectionActionOpenRef: MutableRefObject<boolean>;
  readonly terminalId: string;
}

interface ReadSelectionInput extends TerminalSelectionRefs {
  readonly readTerminalLabel: () => string;
}

interface ShowSelectionInput extends ReadSelectionInput {
  readonly clearSelectionAction: () => void;
  readonly onAddTerminalContext: (selection: TerminalContextSelection) => void;
  readonly onRequestTerminalAnnotation: (input: {
    selection: TerminalContextSelection;
    position: { x: number; y: number };
    selectionRect: { left: number; top: number; right: number; bottom: number } | null;
  }) => void;
}

export function clearSelectionAction(refs: SelectionActionStateRefs) {
  refs.selectionActionRequestIdRef.current += 1;
  if (refs.selectionActionTimerRef.current !== null) {
    window.clearTimeout(refs.selectionActionTimerRef.current);
    refs.selectionActionTimerRef.current = null;
  }
}

function readTerminalSelectionAction(input: ReadSelectionInput): {
  position: { x: number; y: number };
  selection: TerminalContextSelection;
  selectionRect: { left: number; top: number; right: number; bottom: number } | null;
} | null {
  const activeTerminal = input.terminalRef.current;
  const mountElement = input.containerRef.current;
  if (!activeTerminal || !mountElement || !activeTerminal.hasSelection()) return null;
  const normalizedText = activeTerminal
    .getSelection()
    .replace(/\r\n/g, "\n")
    .replace(/^\n+|\n+$/g, "");
  const selectionPosition = activeTerminal.getSelectionPosition();
  if (!selectionPosition || normalizedText.length === 0) return null;
  const lineStart = selectionPosition.start.y + 1;
  const lineEnd = Math.max(lineStart, lineStart + normalizedText.split("\n").length - 1);
  const bounds = mountElement.getBoundingClientRect();
  const rect = getTerminalSelectionRect(mountElement);
  const selectionRect =
    rect === null
      ? null
      : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  const position = resolveTerminalSelectionActionPosition({
    bounds,
    selectionRect: rect === null ? null : { right: rect.right, bottom: rect.bottom },
    pointer: input.selectionPointerRef.current,
  });
  return {
    position,
    selectionRect,
    selection: {
      terminalId: input.terminalId,
      terminalLabel: input.readTerminalLabel(),
      lineStart,
      lineEnd,
      text: normalizedText,
    },
  };
}

export async function showTerminalSelectionAction(input: ShowSelectionInput) {
  if (input.selectionActionOpenRef.current) return;
  const api = readNativeApi();
  if (!api) {
    input.clearSelectionAction();
    return;
  }
  const nextAction = readTerminalSelectionAction(input);
  if (!nextAction) {
    input.clearSelectionAction();
    return;
  }
  const requestId = ++input.selectionActionRequestIdRef.current;
  input.selectionActionOpenRef.current = true;
  try {
    const clicked = await api.contextMenu.show(
      [
        { id: "add-to-chat", label: "Add to chat" },
        { id: "annotate-selection", label: "Annotate selection" },
      ],
      nextAction.position,
    );
    if (requestId !== input.selectionActionRequestIdRef.current) return;
    if (clicked === "add-to-chat") {
      input.onAddTerminalContext(nextAction.selection);
      input.terminalRef.current?.clearSelection();
      input.terminalRef.current?.focus();
      return;
    }
    if (clicked === "annotate-selection") {
      input.onRequestTerminalAnnotation({
        selection: nextAction.selection,
        position: nextAction.position,
        selectionRect: nextAction.selectionRect,
      });
      input.terminalRef.current?.clearSelection();
    }
  } finally {
    if (requestId === input.selectionActionRequestIdRef.current)
      input.selectionActionOpenRef.current = false;
  }
}
