export type MarkdownFormatAction =
  | "bold"
  | "italic"
  | "code"
  | "bullets"
  | "numbers"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "heading-4"
  | "heading-5"
  | "heading-6";

/** What a right-clicked Markdown editor can format. */
export interface MarkdownFormatTarget {
  /** Actions that would do nothing here, such as bold beside a chip. */
  readonly disabled: ReadonlyArray<MarkdownFormatAction>;
}

export interface DesktopMarkdownFormattingBridge {
  readonly markdownFormatting?: {
    /**
     * Registers an editor. `getTarget` answers whether the last right-click was in it, and `apply`
     * receives the action chosen from the native menu that followed.
     */
    register: (editor: {
      getTarget: () => MarkdownFormatTarget | null;
      apply: (action: MarkdownFormatAction) => void;
    }) => () => void;
  };
}
