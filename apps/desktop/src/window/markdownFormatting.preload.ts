import { ipcRenderer } from "electron";
import type { DesktopMarkdownFormattingBridge } from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { desktopIpcChannels } from "../main.channels";
import { isMarkdownFormatAction } from "./markdownFormatting.validation";

type MarkdownFormattingBridge = NonNullable<DesktopMarkdownFormattingBridge["markdownFormatting"]>;
type MarkdownEditor = Parameters<MarkdownFormattingBridge["register"]>[0];

export function createMarkdownFormattingBridge(): MarkdownFormattingBridge {
  const editors = new Set<MarkdownEditor>();

  ipcRenderer.on(desktopIpcChannels.markdownFormatTargetRequest, (_event, requestId: unknown) => {
    let target = null;
    for (const editor of editors) target ??= editor.getTarget();
    ipcRenderer.send(desktopIpcChannels.markdownFormatTargetReply, requestId, target);
  });
  ipcRenderer.on(desktopIpcChannels.markdownFormatApply, (_event, action: unknown) => {
    if (!isMarkdownFormatAction(action)) return;
    // Only the right-clicked editor acts on this.
    for (const editor of editors) editor.apply(action);
  });

  return {
    register: (editor) => {
      editors.add(editor);
      return () => {
        editors.delete(editor);
      };
    },
  };
}
