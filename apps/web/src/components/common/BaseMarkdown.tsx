import { CheckIcon, CopyIcon } from "lucide-react";
import {
  Children,
  isValidElement,
  useCallback,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type MouseEvent,
} from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { copyTextToClipboard } from "~/lib/clipboard/copyText";
import { cn } from "~/lib/utils";

import { resolveDiffThemeName } from "../../lib/diffRendering";
import { useTheme } from "../../hooks/useTheme";
import { openLinkFromClick } from "../../lib/openLink";
import {
  isBareMarkdownWorkspaceEntry,
  resolveMarkdownFileLinkTarget,
  rewriteMarkdownFileUriHref,
} from "../../utils/markdown";
import { SyntaxHighlightedCode } from "../chat/common/SyntaxHighlightedCode";
import { openChatFileTarget } from "../chat/common/chatFileTargets";
import { useFileOpenTarget } from "../files/fileOpenTarget.context";
import { VscodeEntryIcon } from "../chat/common/VscodeEntryIcon";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { createSourcePositionPlugin, sourcePositionProps } from "./BaseMarkdown.sourcePositions";
import { scrollMarkdownFragment } from "./BaseMarkdown.fragments";
import { MarkdownTable } from "./MarkdownTable";

export interface MarkdownAnchorClick {
  href: string;
  workspaceRoot: string | undefined;
}

interface BaseMarkdownProps {
  text: string;
  cwd: string | undefined;
  isStreaming?: boolean;
  className?: string | undefined;
  preserveLineBreaks?: boolean;
  sourceLineMap?: ReadonlyArray<number> | undefined;
  onFileContextMenu?: (input: {
    targetPath: string;
    workspaceRoot: string | undefined;
    kind: "file" | "directory";
    x: number;
    y: number;
  }) => void;
  onAnchorClick?: ((input: MarkdownAnchorClick) => void) | undefined;
}

const CODE_FENCE_LANGUAGE_REGEX = /(?:^|\s)language-([^\s]+)/;

function extractFenceLanguage(className: string | undefined): string {
  const match = className?.match(CODE_FENCE_LANGUAGE_REGEX);
  const raw = match?.[1] ?? "text";
  // Shiki doesn't bundle a gitignore grammar; ini is a close match (#685)
  return raw === "gitignore" ? "ini" : raw;
}

function nodeToPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => nodeToPlainText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeToPlainText(node.props.children);
  }
  return "";
}

function extractCodeBlock(
  children: ReactNode,
): { className: string | undefined; code: string } | null {
  const childNodes = Children.toArray(children);
  if (childNodes.length !== 1) {
    return null;
  }

  const onlyChild = childNodes[0];
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(onlyChild) ||
    onlyChild.type !== "code"
  ) {
    return null;
  }

  return {
    className: onlyChild.props.className,
    code: nodeToPlainText(onlyChild.props.children),
  };
}

function MarkdownCodeBlock({
  code,
  children,
  sourceProps,
}: {
  code: string;
  children: ReactNode;
  sourceProps: Record<string, number | string>;
}) {
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopy = useCallback(() => {
    const onSuccess = (): void => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
      }
      setCopied(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1200);
    };

    void copyTextToClipboard(code)
      .then(onSuccess)
      .catch(() => undefined);
  }, [code]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <div className="chat-markdown-codeblock leading-snug" {...sourceProps}>
      <button
        type="button"
        className="chat-markdown-copy-button"
        onClick={handleCopy}
        title={copied ? "Copied" : "Copy code"}
        aria-label={copied ? "Copied" : "Copy code"}
      >
        {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
      </button>
      {children}
    </div>
  );
}

/**
 * Convert single newlines to CommonMark hard breaks (two trailing spaces).
 * Double newlines (paragraph breaks) are left untouched.
 */
function addHardBreaks(text: string): string {
  // Match a character followed by a single newline that is not followed by another newline.
  return text.replace(/([^\n])\n(?!\n)/g, "$1  \n");
}

export const BaseMarkdown = memo(function BaseMarkdown({
  text,
  cwd,
  isStreaming = false,
  className,
  preserveLineBreaks = false,
  sourceLineMap,
  onFileContextMenu,
  onAnchorClick,
}: BaseMarkdownProps) {
  const markdownRoot = useRef<HTMLDivElement>(null);
  const { resolvedTheme } = useTheme();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const fileOpenTarget = useFileOpenTarget();

  const markdownText = useMemo(
    () => (preserveLineBreaks ? addHardBreaks(text) : text),
    [preserveLineBreaks, text],
  );

  const markdownUrlTransform = useCallback(
    (href: string) => rewriteMarkdownFileUriHref(href) ?? defaultUrlTransform(href),
    [],
  );

  const markdownComponents = useMemo<Components>(
    () => ({
      a({ node: _node, href, ...props }) {
        if (!href) {
          return <a {...props} />;
        }
        const targetPath = resolveMarkdownFileLinkTarget(href, cwd);
        if (!targetPath) {
          const activateLink = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.type === "auxclick" && event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            if (href.startsWith("#")) {
              if (markdownRoot.current) scrollMarkdownFragment(markdownRoot.current, href);
              return;
            }
            if (onAnchorClick) {
              onAnchorClick({ href, workspaceRoot: cwd });
              return;
            }
            openLinkFromClick(href);
          };
          return <a {...props} href={href} onClick={activateLink} onAuxClick={activateLink} />;
        }

        const linkText = typeof props.children === "string" ? props.children : "";
        const targetKind = /[\\/]$/.test(targetPath) ? "directory" : "file";
        return (
          <a
            {...props}
            href={href}
            className="inline-flex items-center gap-1"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (onAnchorClick) {
                onAnchorClick({ href, workspaceRoot: cwd });
                return;
              }
              if (isBareMarkdownWorkspaceEntry(href)) {
                openChatFileTarget(targetPath, cwd, targetKind, fileOpenTarget, () =>
                  openLinkFromClick(href),
                );
              } else {
                openChatFileTarget(targetPath, cwd, targetKind, fileOpenTarget);
              }
            }}
            onContextMenu={
              onFileContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onFileContextMenu({
                      targetPath,
                      workspaceRoot: cwd,
                      kind: targetKind,
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }
                : undefined
            }
          >
            <VscodeEntryIcon
              pathValue={linkText || href}
              kind={targetKind}
              theme={resolvedTheme}
              className="size-3.5 opacity-70"
            />
            <span>{props.children}</span>
          </a>
        );
      },
      code({ node: _node, className: codeClassName, children, ...props }) {
        const inlineText = nodeToPlainText(children).trim();
        const targetPath =
          codeClassName || isBareMarkdownWorkspaceEntry(inlineText)
            ? null
            : resolveMarkdownFileLinkTarget(inlineText, cwd);
        if (!targetPath) {
          return (
            <code className={codeClassName} {...props}>
              {children}
            </code>
          );
        }

        return (
          <code
            className={cn(codeClassName, "inline-flex cursor-pointer items-center gap-1")}
            title="Double-click to open"
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              openChatFileTarget(targetPath, cwd, "file", fileOpenTarget);
            }}
            onContextMenu={
              onFileContextMenu
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onFileContextMenu({
                      targetPath,
                      workspaceRoot: cwd,
                      kind: "file",
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }
                : undefined
            }
            {...props}
          >
            <VscodeEntryIcon
              pathValue={inlineText}
              kind="file"
              theme={resolvedTheme}
              className="size-3 opacity-70"
            />
            <span>{children}</span>
          </code>
        );
      },
      pre({ node: _node, children, ...props }) {
        const codeBlock = extractCodeBlock(children);
        if (!codeBlock) {
          return <pre {...props}>{children}</pre>;
        }

        return (
          <MarkdownCodeBlock code={codeBlock.code} sourceProps={sourcePositionProps(props)}>
            <SyntaxHighlightedCode
              code={codeBlock.code}
              language={extractFenceLanguage(codeBlock.className)}
              themeName={diffThemeName}
              isStreaming={isStreaming}
              fallback={<pre {...props}>{children}</pre>}
            />
          </MarkdownCodeBlock>
        );
      },
      table({ node: _node, children }) {
        return <MarkdownTable>{children}</MarkdownTable>;
      },
      thead({ node: _node, children, ...props }) {
        return <TableHeader {...props}>{children}</TableHeader>;
      },
      tbody({ node: _node, children, ...props }) {
        return <TableBody {...props}>{children}</TableBody>;
      },
      tr({ node: _node, children, className: rowClassName, ...props }) {
        return (
          <TableRow {...props} className={cn(rowClassName, "transition-none hover:bg-transparent")}>
            {children}
          </TableRow>
        );
      },
      th({ node: _node, children, ...props }) {
        return <TableHead {...props}>{children}</TableHead>;
      },
      td({ node: _node, children, ...props }) {
        return <TableCell {...props}>{children}</TableCell>;
      },
    }),
    [
      cwd,
      diffThemeName,
      fileOpenTarget,
      isStreaming,
      onAnchorClick,
      onFileContextMenu,
      resolvedTheme,
    ],
  );

  const rehypePlugins = useMemo(
    () => (sourceLineMap ? [createSourcePositionPlugin(sourceLineMap)] : undefined),
    [sourceLineMap],
  );

  return (
    <div
      ref={markdownRoot}
      className={cn(
        "chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/80",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={markdownComponents}
        urlTransform={markdownUrlTransform}
      >
        {markdownText}
      </ReactMarkdown>
    </div>
  );
});

export default BaseMarkdown;
