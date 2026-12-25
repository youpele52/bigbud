export type MarkdownFormatAction =
  | "bold"
  | "italic"
  | "strikethrough"
  | "code"
  | "link"
  | "clear"
  | "bullets"
  | "numbers"
  | "tasks"
  | "toggle-tasks-done"
  | "quote"
  | "code-block"
  | "rule"
  | "table"
  | "image"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "heading-5"
  | "heading-6";

/** Everything the native menu can send back. Annotating is not formatting: it leaves the text alone. */
export type MarkdownMenuAction = MarkdownFormatAction | "annotate";

/** What a right-clicked Markdown editor can format. */
export interface MarkdownFormatTarget {
  /** Actions that would do nothing here, such as bold beside a chip. */
  readonly disabled: ReadonlyArray<MarkdownFormatAction>;
  /** Set by notes, Kanban tasks and files, which get the longer menu. */
  readonly document?: {
    /** What ticking the selected tasks would do. Null when no task is selected. */
    readonly taskToggle: "tick" | "untick" | null;
    readonly canAnnotate: boolean;
  };
}

export interface DesktopMarkdownFormattingBridge {
  readonly markdownFormatting?: {
    /**
     * Registers an editor. `getTarget` answers whether the last right-click was in it, and `apply`
     * receives the action chosen from the native menu that followed.
     */
    register: (editor: {
      getTarget: () => MarkdownFormatTarget | null;
      apply: (action: MarkdownMenuAction) => void;
    }) => () => void;
  };
}
