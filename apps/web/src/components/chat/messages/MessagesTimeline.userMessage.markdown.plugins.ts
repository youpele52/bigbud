import {
  continuedLineIndentation,
  leadingIndentation,
  originalIndentedBlock,
  originalInlineCode,
  originalText,
  sourceSlice,
  type HastNode,
} from "./MessagesTimeline.userMessage.markdown.source";
import {
  restoreUserMessageTokens,
  splitUserMessageTokens,
  type UserMessageToken,
} from "./MessagesTimeline.userMessage.markdown.tokens";

export const USER_MESSAGE_TOKEN_ATTRIBUTE = "data-user-message-token";

/** Markdown rules that would drop or rewrite characters people type or paste literally. */
const DISABLED_CONSTRUCTS = [
  "characterEscape",
  "characterReference",
  "definition",
  "gfmFootnoteCall",
  "gfmFootnoteDefinition",
  "gfmPotentialFootnoteCall",
  "hardBreakEscape",
  "htmlFlow",
  "htmlText",
  "labelStartImage",
  "setextUnderline",
];

function remarkLiteralUserText(this: { data: () => unknown }): void {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ disable: { null: DISABLED_CONSTRUCTS } });
}

export const USER_MESSAGE_REMARK_PLUGINS = [remarkLiteralUserText];

const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
const BLOCK_TAGS = new Set([...HEADING_TAGS, "blockquote", "hr", "ol", "p", "pre", "table", "ul"]);
const INLINE_TAGS = new Set(["a", "code", "del", "em", "strong"]);
const EMPTY_WHEN_BARE_TAGS = new Set([...HEADING_TAGS, "blockquote"]);
const BLOCK_CONTAINER_TAGS = new Set(["blockquote", "li"]);

interface VisitContext {
  /** Inside code or a link, where mentions stay as typed. */
  literal: boolean;
  /** Width of the list indentation and quote markers before this block's text. */
  prefixWidth: number;
}

function textNode(value: string): HastNode {
  return { type: "text", value };
}

function paragraph(children: HastNode[]): HastNode {
  return { type: "element", tagName: "p", properties: {}, children };
}

function tokenElement(index: number): HastNode {
  return {
    type: "element",
    tagName: "span",
    properties: { [USER_MESSAGE_TOKEN_ATTRIBUTE]: String(index) },
    children: [],
  };
}

function isBlankBesideBlock(children: ReadonlyArray<HastNode>, index: number): boolean {
  return (
    !children[index]?.value?.trim() &&
    [children[index - 1], children[index + 1]].some((node) => BLOCK_TAGS.has(node?.tagName ?? ""))
  );
}

/** Marks that Markdown consumed but the sender most likely meant literally. */
function literalWrapper(node: HastNode, source: string): readonly [string, string] | null {
  // `__init__` is far more often a name than bold text.
  if (node.tagName === "strong") {
    return /^__\S+__$/.test(sourceSlice(node, source) ?? "") ? ["__", "__"] : null;
  }
  if (node.tagName === "a") {
    return /^<[^\n]*>$/.test(sourceSlice(node, source) ?? "") ? ["<", ">"] : null;
  }
  return null;
}

export function createUserMessageRehypePlugin(
  tokens: ReadonlyArray<UserMessageToken>,
  leadingTokenIndexes: ReadonlyArray<number>,
) {
  const textWithTokens = (value: string): HastNode[] =>
    splitUserMessageTokens(value, tokens.length).map((part) =>
      typeof part === "string" ? textNode(part) : tokenElement(part.index),
    );

  const restoreProperties = (node: HastNode) => {
    const properties = node.properties ?? {};
    for (const [key, value] of Object.entries(properties)) {
      if (typeof value === "string") {
        properties[key] = restoreUserMessageTokens(value, tokens);
      } else if (Array.isArray(value)) {
        properties[key] = value.map((item: unknown) =>
          typeof item === "string" ? restoreUserMessageTokens(item, tokens) : item,
        );
      }
    }
  };

  const visitChildren = (parent: HastNode, source: string, context: VisitContext) => {
    const children = parent.children ?? [];
    const atRoot = parent.type === "root";
    parent.children = children.flatMap((child, index): HastNode[] => {
      if (child.type === "text") {
        // CSS preserves line breaks, so spacing between blocks must not add blank lines.
        if (BLOCK_CONTAINER_TAGS.has(parent.tagName ?? "") && isBlankBesideBlock(children, index)) {
          return [];
        }
        const followsHardBreak =
          children[index - 2]?.tagName === "br" && children[index - 1]?.value === "\n";
        const value =
          (followsHardBreak ? continuedLineIndentation(child, source, context.prefixWidth) : "") +
          originalText(child, source, context.prefixWidth);
        return context.literal
          ? [textNode(restoreUserMessageTokens(value, tokens))]
          : textWithTokens(value);
      }
      // The line break itself is already in the text that follows.
      if (child.tagName === "br" && children[index + 1]?.value?.startsWith("\n")) return [];
      if (EMPTY_WHEN_BARE_TAGS.has(child.tagName ?? "")) {
        const isEmpty = !child.children?.some(
          (node) => node.type === "element" || node.value?.trim(),
        );
        if (isEmpty) return [paragraph([textNode(sourceSlice(child, source) ?? "")])];
      }
      if (child.tagName === "pre") {
        const block = originalIndentedBlock(child, source, atRoot);
        if (block !== null) return [paragraph(textWithTokens(block))];
      }
      if (child.tagName === "code" && parent.tagName !== "pre") {
        const code = originalInlineCode(child, source, context.prefixWidth);
        if (code !== null) child.children = [textNode(code)];
      }

      restoreProperties(child);
      const startsBlock = child.tagName === "p" || child.tagName === "li";
      const blockStart = child.tagName === "li" ? child.children?.find((n) => n.position) : child;
      visitChildren(child, source, {
        literal: context.literal || child.tagName === "code" || child.tagName === "a",
        prefixWidth:
          startsBlock && !atRoot
            ? (blockStart?.position?.start.column ?? 1) - 1
            : context.prefixWidth,
      });
      if (atRoot && child.tagName === "p") {
        const indentation = leadingIndentation(child, source);
        if (indentation) child.children?.unshift(textNode(indentation));
      }
      const indentation =
        index > 0 && INLINE_TAGS.has(child.tagName ?? "")
          ? continuedLineIndentation(child, source, context.prefixWidth)
          : "";
      const wrapper = literalWrapper(child, source);
      if (!wrapper) return indentation ? [textNode(indentation), child] : [child];
      const inner = child.tagName === "a" ? [child] : (child.children ?? []);
      inner.unshift(textNode(indentation + wrapper[0]));
      inner.push(textNode(wrapper[1]));
      return inner;
    });
  };

  return () =>
    (tree: unknown, file: { readonly value: unknown }): void => {
      const root = tree as HastNode;
      visitChildren(root, String(file.value), { literal: false, prefixWidth: 0 });
      if (leadingTokenIndexes.length === 0) return;
      const leading = leadingTokenIndexes.flatMap((index) => [tokenElement(index), textNode(" ")]);
      const first = root.children?.[0];
      if (first?.tagName === "p") {
        first.children = [...leading, ...(first.children ?? [])];
      } else {
        root.children = [paragraph(leading), ...(root.children ?? [])];
      }
    };
}
