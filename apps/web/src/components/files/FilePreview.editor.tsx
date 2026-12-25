import { Editor, type EditorFactory } from "@pierre/diffs-edit/edit";
import { EditProvider, File } from "@pierre/diffs-edit/react";
import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";

import { isMarkdownFilePath } from "./FilePreview.logic";
import { changeFileEditDraft, trackFileEditSession } from "./fileEditDrafts";
import { resolveDiffThemeName } from "../../lib/diffRendering";
import { useTheme } from "../../hooks/useTheme";
import { describeMarkdownDocument, registerMarkdownEditor } from "../../lib/markdownEditors";
import { formatMarkdownText } from "../../logic/markdown/formatting.logic";
import { continueMarkdownList } from "../../logic/markdown/lists.logic";
import {
  applyFileEditorChange,
  readFileEditorSelection,
  type FileEditor,
} from "./FilePreview.editor.markdown";

/**
 * The editor paints the pane fill the read-only preview sits on, instead of the syntax theme's
 * opaque background, so switching to edit keeps the panel tone and the translucent material.
 */
const FILE_PREVIEW_EDITOR_UNSAFE_CSS = `
:host {
  --diffs-bg: var(--app-shell-pane-fill);
  background-color: var(--diffs-bg);
}
`;

/** Whether an event came from the file's text, not from the editor's own search field. */
function isInEditedText(event: Event): boolean {
  const [target] = event.composedPath();
  return target instanceof Element && target.closest("[contenteditable=true]") !== null;
}

interface FilePreviewEditorProps {
  readonly fileKey: string;
  readonly relativePath: string;
  readonly initialContents: string;
}

export function FilePreviewEditor({
  fileKey,
  relativePath,
  initialContents,
}: FilePreviewEditorProps) {
  const { resolvedTheme } = useTheme();
  const initial = useRef(initialContents);
  useEffect(() => trackFileEditSession(fileKey), [fileKey]);
  const file = useMemo(() => ({ name: relativePath, contents: initial.current }), [relativePath]);

  const isMarkdown = isMarkdownFilePath(relativePath);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<FileEditor | null>(null);
  const createEditor = useMemo<EditorFactory<undefined, undefined>>(
    () => (type, options, editStateKey) => {
      const editor = new Editor(type, options, editStateKey);
      if (editor.type === "file") editorRef.current = editor as unknown as FileEditor;
      return editor;
    },
    [],
  );

  useEffect(() => {
    if (!isMarkdown) return;
    return registerMarkdownEditor({
      contains: (event) =>
        event.target instanceof Node &&
        Boolean(containerRef.current?.contains(event.target)) &&
        isInEditedText(event),
      read: () => editorRef.current && readFileEditorSelection(editorRef.current),
      describe: (selection) => describeMarkdownDocument(selection),
      apply: ({ text, start, end }, action) => {
        const change = action !== "annotate" && formatMarkdownText(text, start, end, action);
        if (change && editorRef.current) applyFileEditorChange(editorRef.current, change);
      },
    });
  }, [isMarkdown]);

  const continueList = (event: KeyboardEvent) => {
    const hasModifier = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    if (!isMarkdown || event.key !== "Enter" || hasModifier) return;
    if (event.nativeEvent.isComposing || !isInEditedText(event.nativeEvent)) return;
    const selection = editorRef.current && readFileEditorSelection(editorRef.current);
    if (!selection || selection.start !== selection.end) return;
    const change = continueMarkdownList(selection.text, selection.start);
    if (!change || !editorRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    applyFileEditorChange(editorRef.current, change);
  };

  return (
    <div
      ref={containerRef}
      className="min-h-0 flex-1 overflow-auto"
      data-file-preview-editor
      onKeyDownCapture={continueList}
    >
      <EditProvider createEditor={createEditor}>
        <File
          file={file}
          edit
          options={{
            theme: resolveDiffThemeName(resolvedTheme),
            themeType: resolvedTheme,
            overflow: "scroll",
            disableFileHeader: true,
            unsafeCSS: FILE_PREVIEW_EDITOR_UNSAFE_CSS,
          }}
          onEditChange={(event) => changeFileEditDraft(fileKey, event.file.contents)}
          onEditComplete={(event) => {
            if (event.file) changeFileEditDraft(fileKey, event.file.contents);
            return "reject";
          }}
        />
      </EditProvider>
    </div>
  );
}
