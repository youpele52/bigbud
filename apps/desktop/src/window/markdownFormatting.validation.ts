import type {
  MarkdownFormatAction,
  MarkdownFormatTarget,
  MarkdownMenuAction,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";

export const MARKDOWN_MENU_LABELS: Record<MarkdownMenuAction, string> = {
  bold: "Bold",
  italic: "Italic",
  strikethrough: "Strikethrough",
  code: "Inline code",
  link: "Link",
  clear: "Clear formatting",
  bullets: "Bulleted list",
  numbers: "Numbered list",
  tasks: "Checklist",
  "toggle-tasks-done": "Tick",
  quote: "Quote",
  "code-block": "Code block",
  rule: "Horizontal line",
  table: "Table",
  image: "Image link",
  "heading-1": "Heading 1",
  "heading-2": "Heading 2",
  "heading-3": "Heading 3",
  "heading-4": "Heading 4",
  "heading-5": "Heading 5",
  "heading-6": "Heading 6",
  annotate: "Annotate selection",
};

export function isMarkdownMenuAction(value: unknown): value is MarkdownMenuAction {
  return typeof value === "string" && Object.hasOwn(MARKDOWN_MENU_LABELS, value);
}

function isMarkdownFormatAction(value: unknown): value is MarkdownFormatAction {
  return isMarkdownMenuAction(value) && value !== "annotate";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isMarkdownFormatTarget(value: unknown): value is MarkdownFormatTarget {
  if (!isRecord(value) || !Array.isArray(value.disabled)) return false;
  if (!value.disabled.every(isMarkdownFormatAction)) return false;
  const { document } = value;
  if (document === undefined) return true;
  return (
    isRecord(document) &&
    typeof document.canAnnotate === "boolean" &&
    (document.taskToggle === null ||
      document.taskToggle === "tick" ||
      document.taskToggle === "untick")
  );
}
