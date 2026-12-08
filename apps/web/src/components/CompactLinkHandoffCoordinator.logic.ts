import type { CompactChatLinkHandoff } from "@bigbud/contracts/server/ipc.ts";
import { defaultUrlTransform } from "react-markdown";

import {
  isBareMarkdownWorkspaceEntry,
  resolveMarkdownFileLinkTarget,
  rewriteMarkdownFileUriHref,
} from "~/utils/markdown";

export function resolveCompactLinkWorkspaceRoot(
  handoff: CompactChatLinkHandoff,
  fallbackWorkspaceRoot: string | undefined,
): string | undefined {
  return handoff.workspaceRoot ?? fallbackWorkspaceRoot;
}

export async function handleCompactLinkHandoff(input: {
  action: CompactChatLinkHandoff;
  navigateToThread: (threadId: string) => Promise<void>;
  workspaceRoot: () => string | undefined;
  isCurrent: () => boolean;
  openFile: (
    targetPath: string,
    workspaceRoot: string | undefined,
    kind: "file" | "directory",
    onMissing?: () => void,
  ) => void;
  openBrowser: (url: string) => void;
}): Promise<void> {
  await input.navigateToThread(input.action.threadId);
  if (!input.isCurrent()) return;

  const href =
    rewriteMarkdownFileUriHref(input.action.href) ?? defaultUrlTransform(input.action.href);
  if (!href) return;

  const workspaceRoot = input.workspaceRoot();
  const targetPath = resolveMarkdownFileLinkTarget(href, workspaceRoot);
  if (targetPath) {
    const kind = /[\\/]$/.test(targetPath) ? "directory" : "file";
    if (isBareMarkdownWorkspaceEntry(href)) {
      input.openFile(targetPath, workspaceRoot, kind, () => {
        if (input.isCurrent()) input.openBrowser(href);
      });
    } else input.openFile(targetPath, workspaceRoot, kind);
  } else {
    input.openBrowser(href);
  }
}
