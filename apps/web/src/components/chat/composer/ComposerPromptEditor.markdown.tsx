import type { ServerDiscoveredSkill } from "@bigbud/contracts/server/server.providers.ts";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  COMMAND_PRIORITY_NORMAL,
  HISTORY_PUSH_TAG,
  KEY_ENTER_COMMAND,
} from "lexical";
import { useEffect, useEffectEvent } from "react";

import { registerMarkdownEditor, type MarkdownSelection } from "../../../lib/markdownEditors";
import { type TerminalContextDraft } from "../../../lib/terminalContext";
import { collapseExpandedComposerCursor } from "../../../logic/composer";
import { formatComposerText } from "../../../logic/composer/formatting.logic";
import { continueMarkdownList } from "../../../logic/markdown/lists.logic";
import type { MarkdownTextChange } from "../../../logic/markdown/textEdits.logic";
import {
  $setComposerEditorPrompt,
  $setSelectionRangeAtComposerOffsets,
  getSelectionRangeForExpandedComposerOffsets,
} from "./ComposerPromptEditor.nodes.helpers";

const INLINE_ACTIONS = ["bold", "italic", "code"] as const;

function $readComposerRange(): MarkdownSelection | null {
  const range = getSelectionRangeForExpandedComposerOffsets($getSelection());
  return range ? { text: $getRoot().getTextContent(), ...range } : null;
}

/** Continues Markdown lists on a new line and applies formatting from the desktop edit menu. */
export function ComposerMarkdownPlugin(props: {
  disabled: boolean;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  discoveredSkills: ReadonlyArray<ServerDiscoveredSkill>;
}) {
  const [editor] = useLexicalComposerContext();

  const $applyChange = useEffectEvent((change: MarkdownTextChange) => {
    $setComposerEditorPrompt(change.text, props.terminalContexts, props.discoveredSkills);
    $setSelectionRangeAtComposerOffsets(
      collapseExpandedComposerCursor(change.text, change.start),
      collapseExpandedComposerCursor(change.text, change.end),
    );
  });
  const isDisabled = useEffectEvent(() => props.disabled);

  useEffect(
    () =>
      // Runs after the send and suggestion-menu handlers, so only an Enter that would insert a
      // line break gets here.
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => {
          if (!event || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) {
            return false;
          }
          const selection = $getSelection();
          if (editor.isComposing() || !$isRangeSelection(selection) || !selection.isCollapsed()) {
            return false;
          }
          const range = $readComposerRange();
          const change = range && continueMarkdownList(range.text, range.start);
          if (!change) return false;
          event.preventDefault();
          editor.update(() => $applyChange(change), { tag: HISTORY_PUSH_TAG });
          return true;
        },
        COMMAND_PRIORITY_NORMAL,
      ),
    [editor],
  );

  useEffect(
    () =>
      registerMarkdownEditor({
        contains: (event) =>
          event.target instanceof Node && Boolean(editor.getRootElement()?.contains(event.target)),
        read: () => (isDisabled() ? null : editor.getEditorState().read($readComposerRange)),
        describe: ({ text, start, end }) => ({
          disabled: INLINE_ACTIONS.filter(
            (action) => !formatComposerText(text, start, end, action),
          ),
        }),
        apply: ({ text, start, end }, action) => {
          const change = action !== "annotate" && formatComposerText(text, start, end, action);
          if (change) editor.update(() => $applyChange(change), { tag: HISTORY_PUSH_TAG });
          editor.focus();
        },
      }),
    [editor],
  );

  return null;
}
