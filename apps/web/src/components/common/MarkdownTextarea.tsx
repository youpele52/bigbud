import {
  useEffect,
  useEffectEvent,
  useRef,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
} from "react";

import {
  describeMarkdownDocument,
  registerMarkdownEditor,
  type MarkdownSelection,
} from "../../lib/markdownEditors";
import { formatMarkdownText } from "../../logic/markdown/formatting.logic";
import { continueMarkdownList } from "../../logic/markdown/lists.logic";
import { textDifference, type MarkdownTextChange } from "../../logic/markdown/textEdits.logic";
import { Textarea } from "../ui/textarea";

function readSelection(textarea: HTMLTextAreaElement): MarkdownSelection {
  const { selectionStart, selectionEnd, value } = textarea;
  return { text: value, start: selectionStart, end: selectionEnd };
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Edits as typed input, which keeps the undo history and fires the usual change event. */
function applyChange(textarea: HTMLTextAreaElement, change: MarkdownTextChange): void {
  const before = textarea.value;
  const { from, to, insert } = textDifference(before, change.text);
  const select = () => {
    textarea.focus();
    textarea.setSelectionRange(from, to);
  };
  select();
  if (insert.includes("\n")) {
    // `insertText` adds one line at a time and takes a minute for a long note. A textarea keeps only
    // the text of inserted HTML, in one step.
    document.execCommand("insertHTML", false, escapeHtml(insert));
    if (textarea.value !== change.text) {
      // A browser that refused has nothing to undo, except what the user typed before.
      if (textarea.value !== before) document.execCommand("undo");
      select();
      document.execCommand("insertText", false, insert);
    }
  } else if (insert) {
    document.execCommand("insertText", false, insert);
  } else if (from !== to) {
    document.execCommand("delete");
  }
  if (textarea.value === change.text) textarea.setSelectionRange(change.start, change.end);
}

interface MarkdownTextareaProps extends ComponentProps<typeof Textarea> {
  textareaRef?: RefObject<HTMLTextAreaElement | null> | undefined;
  /** Adds **Annotate selection** to the desktop menu. */
  onAnnotate?: ((selection: MarkdownSelection) => void) | undefined;
}

/** A textarea for Markdown source: it continues lists and offers formatting on right-click. */
export function MarkdownTextarea({
  textareaRef,
  onAnnotate,
  onKeyDown,
  ...props
}: MarkdownTextareaProps) {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = textareaRef ?? ownRef;

  const canAnnotate = ({ text, start, end }: MarkdownSelection) =>
    onAnnotate !== undefined && text.slice(start, end).trim().length >= 2;
  const describe = useEffectEvent((selection: MarkdownSelection) =>
    describeMarkdownDocument(selection, canAnnotate(selection)),
  );
  const annotate = useEffectEvent((selection: MarkdownSelection) => onAnnotate?.(selection));

  useEffect(
    () =>
      registerMarkdownEditor({
        contains: (event) => event.target === ref.current,
        read: () => {
          const textarea = ref.current;
          return textarea && !textarea.disabled && !textarea.readOnly
            ? readSelection(textarea)
            : null;
        },
        describe: (selection) => describe(selection),
        apply: (selection, action) => {
          if (action === "annotate") {
            annotate(selection);
            return;
          }
          const change = formatMarkdownText(selection.text, selection.start, selection.end, action);
          if (change && ref.current) applyChange(ref.current, change);
        },
      }),
    [ref],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    const hasModifier = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    if (event.key !== "Enter" || hasModifier || event.defaultPrevented) return;
    if (event.nativeEvent.isComposing) return;
    const { text, start, end } = readSelection(event.currentTarget);
    const change = start === end ? continueMarkdownList(text, start) : null;
    if (!change) return;
    event.preventDefault();
    applyChange(event.currentTarget, change);
  };

  return <Textarea {...props} ref={ref} onKeyDown={handleKeyDown} />;
}
