import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  HISTORY_PUSH_TAG,
  type LexicalEditor,
} from "lexical";

import {
  $selectionTouchesInlineToken,
  $setSelectionAtComposerOffset,
  collectTerminalContextIds,
} from "./ComposerPromptEditor.nodes.helpers";
import type { ComposerPromptEditorDictationSnapshot } from "./ComposerPromptEditor.shared";

export function readComposerDictationSnapshot(
  editor: LexicalEditor,
  cursor: number,
): ComposerPromptEditorDictationSnapshot {
  const editorState = editor.getEditorState();
  let value = "";
  let terminalContextIds: string[] = [];
  editorState.read(() => {
    value = $getRoot().getTextContent();
    terminalContextIds = collectTerminalContextIds($getRoot());
  });
  return { value, cursor, terminalContextIds, editorState };
}

export function insertComposerDictationAtSnapshot(
  editor: LexicalEditor,
  text: string,
  snapshot: ComposerPromptEditorDictationSnapshot,
): boolean {
  if (!text || editor.getEditorState() !== snapshot.editorState) return false;
  let inserted = false;
  editor.update(
    () => {
      const root = $getRoot();
      const terminalContextIds = collectTerminalContextIds(root);
      if (
        root.getTextContent() !== snapshot.value ||
        terminalContextIds.length !== snapshot.terminalContextIds.length ||
        terminalContextIds.some((id, index) => id !== snapshot.terminalContextIds[index])
      ) {
        return;
      }
      let selection = $getSelection();
      if (!$isRangeSelection(selection)) {
        $setSelectionAtComposerOffset(snapshot.cursor);
        selection = $getSelection();
      }
      if (!$isRangeSelection(selection) || $selectionTouchesInlineToken(selection)) return;
      selection.insertText(text);
      inserted = true;
    },
    { tag: HISTORY_PUSH_TAG },
  );
  return inserted;
}

export function insertComposerDictationAtCurrentSelection(
  editor: LexicalEditor,
  text: string,
): boolean {
  if (!text) return false;
  let inserted = false;
  editor.update(
    () => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || $selectionTouchesInlineToken(selection)) return;
      selection.insertText(text);
      inserted = true;
    },
    { tag: HISTORY_PUSH_TAG },
  );
  return inserted;
}
