/** Recovers the exact characters a sent message was typed with, where Markdown normalizes them. */

export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: {
    start: { offset?: number; column?: number };
    end: { offset?: number };
  };
}

export function sourceSlice(node: HastNode, source: string): string | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? null : source.slice(start, end);
}

/** Whitespace typed before a node on its first line. */
export function leadingIndentation(node: HastNode, source: string): string {
  const start = node.position?.start.offset ?? 0;
  const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  return before.trim() ? "" : before;
}

/** Drops the first `width` columns of list indentation and quote markers. Tabs stop every 4. */
function dropPrefixColumns(line: string, width: number): string {
  let column = 0;
  let index = 0;
  while (column < width && /[ \t>]/.test(line[index] ?? "")) {
    column += line[index] === "\t" ? 4 - (column % 4) : 1;
    index += 1;
  }
  return " ".repeat(Math.max(0, column - width)) + line.slice(index);
}

/** Cleans continued lines, keeping any indentation beyond the container's own. */
function stripContainerPrefix(text: string, prefixWidth: number): string {
  return text
    .split("\n")
    .map((line, index) => (index === 0 ? line : dropPrefixColumns(line, prefixWidth)))
    .join("\n");
}

/** Indentation before formatting, code or a link that starts a continued line. */
export function continuedLineIndentation(
  node: HastNode,
  source: string,
  prefixWidth: number,
): string {
  const start = node.position?.start.offset;
  if (start === undefined) return "";
  const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
  return /^[ \t>]*$/.test(before) ? dropPrefixColumns(before, prefixWidth) : "";
}

function sameIgnoringWhitespace(left: string, right: string): boolean {
  return left.replace(/\s+/g, " ").trim() === right.replace(/\s+/g, " ").trim();
}

/** Markdown strips the indentation of continued lines, which pasted stack traces rely on. */
export function originalText(node: HastNode, source: string, prefixWidth: number): string {
  const value = node.value ?? "";
  const slice = sourceSlice(node, source);
  if (slice === null || !slice.includes("\n")) return value;
  const original = stripContainerPrefix(slice, prefixWidth);
  return sameIgnoringWhitespace(original, value) ? original : value;
}

/** Markdown turns line breaks inside inline code into spaces. */
export function originalInlineCode(
  node: HastNode,
  source: string,
  prefixWidth: number,
): string | null {
  const content = /^(`+)([\s\S]*?)\1$/.exec(sourceSlice(node, source) ?? "")?.[2];
  if (!content?.includes("\n")) return null;
  const original = stripContainerPrefix(content, prefixWidth);
  const value = node.children?.[0]?.value ?? "";
  return sameIgnoringWhitespace(original, value) ? original : null;
}

/** An indented block is pasted text, not a request for a code block. Null for fenced code. */
export function originalIndentedBlock(
  node: HastNode,
  source: string,
  atRoot: boolean,
): string | null {
  const slice = sourceSlice(node, source);
  if (slice === null || /^\s*(```|~~~)/.test(slice)) return null;
  if (atRoot) return leadingIndentation(node, source) + slice;
  const code = node.children?.[0]?.children?.[0]?.value ?? "";
  return code.replace(/\n$/, "").replace(/^(?=.)/gm, "    ");
}
