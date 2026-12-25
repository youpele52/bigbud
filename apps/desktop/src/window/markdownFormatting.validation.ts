import type {
  MarkdownFormatAction,
  MarkdownFormatTarget,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";

export const MARKDOWN_FORMAT_LABELS: Record<MarkdownFormatAction, string> = {
  bold: "Bold",
  italic: "Italic",
  code: "Inline code",
  bullets: "Bulleted list",
  numbers: "Numbered list",
  "heading-1": "Heading 1",
  "heading-2": "Heading 2",
  "heading-3": "Heading 3",
  "heading-4": "Heading 4",
  "heading-5": "Heading 5",
  "heading-6": "Heading 6",
};

export function isMarkdownFormatAction(value: unknown): value is MarkdownFormatAction {
  return typeof value === "string" && Object.hasOwn(MARKDOWN_FORMAT_LABELS, value);
}

export function isMarkdownFormatTarget(value: unknown): value is MarkdownFormatTarget {
  return (
    typeof value === "object" &&
    value !== null &&
    "disabled" in value &&
    Array.isArray(value.disabled) &&
    value.disabled.every(isMarkdownFormatAction)
  );
}
