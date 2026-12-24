import { type ServerDiscoveredSkill } from "@bigbud/contracts";
import type { EditorState } from "lexical";
import { type ClipboardEventHandler } from "react";

import { type TerminalContextDraft } from "~/lib/terminalContext";

export interface ComposerPromptEditorDictationSnapshot {
  readonly value: string;
  readonly cursor: number;
  readonly terminalContextIds: string[];
  readonly editorState: EditorState;
}

export interface ComposerPromptEditorHandle {
  focus: () => void;
  focusAt: (cursor: number) => void;
  focusAtEnd: () => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    terminalContextIds: string[];
  };
  readDictationSnapshot: () => ComposerPromptEditorDictationSnapshot;
  insertDictationAtSnapshot: (
    text: string,
    snapshot: ComposerPromptEditorDictationSnapshot,
  ) => boolean;
  insertDictationAtCurrentSelection: (text: string) => boolean;
}

export interface ComposerPromptEditorProps {
  value: string;
  cursor: number;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  discoveredSkills?: ReadonlyArray<ServerDiscoveredSkill> | undefined;
  disabled: boolean;
  placeholder: string;
  /** Ghost-text prompt suggestion for an empty composer; never sent unless accepted. */
  promptSuggestion?: string | null | undefined;
  className?: string;
  compact?: boolean;
  onRemoveTerminalContext: (contextId: string) => void;
  onChange: (
    nextValue: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    terminalContextIds: string[],
  ) => void;
  onCommandKeyDown?: (
    key: "ArrowDown" | "ArrowUp" | "Enter" | "Tab" | "Backspace" | "Escape",
    event: KeyboardEvent,
  ) => boolean;
  onPaste: ClipboardEventHandler<HTMLElement>;
  onFocusChange?: ((focused: boolean) => void) | undefined;
}
