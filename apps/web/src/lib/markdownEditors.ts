import type {
  MarkdownFormatAction,
  MarkdownFormatTarget,
  MarkdownMenuAction,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";

import { describeSelectedTasks } from "../logic/markdown/formatting.blocks.logic";
import { formatMarkdownText } from "../logic/markdown/formatting.logic";

export interface MarkdownSelection {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface MarkdownEditorTarget {
  /** Whether a right-click landed in the editable text. */
  contains: (event: MouseEvent) => boolean;
  /** The current text and selection, or null while it cannot be edited. */
  read: () => MarkdownSelection | null;
  describe: (selection: MarkdownSelection) => MarkdownFormatTarget;
  apply: (selection: MarkdownSelection, action: MarkdownMenuAction) => void;
}

/** Offers an editor's formatting in the desktop edit menu. Does nothing in the browser version. */
export function registerMarkdownEditor(target: MarkdownEditorTarget): () => void {
  const bridge = window.desktopBridge?.markdownFormatting;
  if (!bridge) return () => {};
  let isTarget = false;
  // The live selection can move while the native menu is open, so format what was clicked.
  let clicked: MarkdownSelection | null = null;
  const onContextMenu = (event: MouseEvent) => {
    clicked = null;
    isTarget = target.contains(event);
  };
  window.addEventListener("contextmenu", onContextMenu, true);
  const unregister = bridge.register({
    getTarget: () => {
      clicked = isTarget ? target.read() : null;
      return clicked && target.describe(clicked);
    },
    apply: (action) => {
      const selection = clicked;
      clicked = null;
      if (selection && target.read()?.text === selection.text) target.apply(selection, action);
    },
  });
  return () => {
    window.removeEventListener("contextmenu", onContextMenu, true);
    unregister();
  };
}

const DOCUMENT_ACTIONS_THAT_CAN_FAIL = [
  "bold",
  "italic",
  "strikethrough",
  "code",
  "link",
  "clear",
  "image",
] as const satisfies ReadonlyArray<MarkdownFormatAction>;

/** The longer menu for notes, Kanban tasks and files. */
export function describeMarkdownDocument(
  { text, start, end }: MarkdownSelection,
  canAnnotate = false,
): MarkdownFormatTarget {
  return {
    disabled: DOCUMENT_ACTIONS_THAT_CAN_FAIL.filter(
      (action) => !formatMarkdownText(text, start, end, action),
    ),
    document: { taskToggle: describeSelectedTasks(text, start, end), canAnnotate },
  };
}
