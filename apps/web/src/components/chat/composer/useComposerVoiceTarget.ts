import { useCallback, type RefObject } from "react";

import {
  type ComposerPromptEditorDictationSnapshot,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditor";
import { useComposerVoiceOwner } from "./useComposerVoiceOwner";

export function useComposerVoiceTarget(
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  identity: string,
) {
  const voiceOwner = useComposerVoiceOwner(identity);
  const readSnapshot = useCallback(
    () => editorRef.current?.readDictationSnapshot() ?? null,
    [editorRef],
  );
  const insertAtSnapshot = useCallback(
    (text: string, snapshot: ComposerPromptEditorDictationSnapshot) =>
      editorRef.current?.insertDictationAtSnapshot(text, snapshot) ?? false,
    [editorRef],
  );
  const insertAtCurrentSelection = useCallback(
    (text: string) => editorRef.current?.insertDictationAtCurrentSelection(text) ?? false,
    [editorRef],
  );

  return {
    ...voiceOwner,
    readSnapshot,
    insertAtSnapshot,
    insertAtCurrentSelection,
  };
}
