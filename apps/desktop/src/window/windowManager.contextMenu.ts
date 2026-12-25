import { Menu } from "electron";
import type { BrowserWindow, ContextMenuParams, MenuItemConstructorOptions } from "electron";
import type {
  MarkdownFormatAction,
  MarkdownFormatTarget,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { desktopIpcChannels } from "../main.channels";
import { MARKDOWN_FORMAT_LABELS, isMarkdownFormatTarget } from "./markdownFormatting.validation";

/** A busy page must not hold the menu back, so it opens without formatting after this long. */
export const MARKDOWN_FORMAT_TARGET_TIMEOUT_MS = 150;

const INLINE_ACTIONS = ["bold", "italic", "code"] as const;
const LIST_ACTIONS = ["bullets", "numbers"] as const;
const HEADING_ACTIONS = [
  "heading-1",
  "heading-2",
  "heading-3",
  "heading-4",
  "heading-5",
  "heading-6",
] as const;

function buildFormattingItems(
  target: MarkdownFormatTarget,
  apply: (action: MarkdownFormatAction) => void,
): MenuItemConstructorOptions[] {
  const toItem = (action: MarkdownFormatAction): MenuItemConstructorOptions => ({
    label: MARKDOWN_FORMAT_LABELS[action],
    enabled: !target.disabled.includes(action),
    click: () => apply(action),
  });
  return [
    { type: "separator" },
    ...INLINE_ACTIONS.map(toItem),
    { type: "separator" },
    ...LIST_ACTIONS.map(toItem),
    { label: "Heading", submenu: HEADING_ACTIONS.map(toItem) },
  ];
}

function buildEditItems(
  window: BrowserWindow,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];
  if (params.misspelledWord) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      template.push({
        label: suggestion,
        click: () => window.webContents.replaceMisspelling(suggestion),
      });
    }
    if (params.dictionarySuggestions.length === 0) {
      template.push({ label: "No suggestions", enabled: false });
    }
    template.push({ type: "separator" });
  }
  if (params.mediaType === "image") {
    template.push({
      label: "Copy image",
      click: () => window.webContents.copyImageAt(params.x, params.y),
    });
    template.push({ type: "separator" });
  }
  template.push(
    { role: "cut", enabled: params.editFlags.canCut },
    { role: "copy", enabled: params.editFlags.canCopy },
    { role: "paste", enabled: params.editFlags.canPaste },
    { role: "selectAll", label: "Select all", enabled: params.editFlags.canSelectAll },
  );
  return template;
}

/** The app window's edit menu. In a Markdown editor it also offers formatting. */
export function bindEditContextMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  let latestRequestId = 0;
  let settle: ((target: MarkdownFormatTarget | null) => void) | null = null;

  // Scoped to this window's page, so browser guests cannot answer.
  contents.ipc.on(
    desktopIpcChannels.markdownFormatTargetReply,
    (event, requestId: unknown, target: unknown) => {
      if (event.senderFrame !== contents.mainFrame || requestId !== latestRequestId) return;
      settle?.(isMarkdownFormatTarget(target) ? target : null);
    },
  );

  const openMenu = (params: ContextMenuParams, target: MarkdownFormatTarget | null) => {
    if (window.isDestroyed()) return;
    const template = buildEditItems(window, params);
    if (target) {
      template.push(
        ...buildFormattingItems(target, (action) =>
          contents.send(desktopIpcChannels.markdownFormatApply, action),
        ),
      );
    }
    Menu.buildFromTemplate(template).popup({ window });
  };

  contents.on("context-menu", (event, params) => {
    event.preventDefault();
    latestRequestId += 1;
    settle = null;
    // The page cannot see right-clicks inside embedded frames, so it could name the wrong editor.
    if (!params.isEditable || params.frame !== contents.mainFrame) {
      openMenu(params, null);
      return;
    }
    const requestId = latestRequestId;
    const finish = (target: MarkdownFormatTarget | null) => {
      clearTimeout(timer);
      if (requestId !== latestRequestId || settle !== finish) return;
      settle = null;
      openMenu(params, target);
    };
    const timer = setTimeout(() => finish(null), MARKDOWN_FORMAT_TARGET_TIMEOUT_MS);
    settle = finish;
    contents.send(desktopIpcChannels.markdownFormatTargetRequest, requestId);
  });
}
