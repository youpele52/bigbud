import type {
  DesktopMarkdownFormattingBridge,
  MarkdownFormatTarget,
  MarkdownMenuAction,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { vi } from "vitest";

type Bridge = NonNullable<DesktopMarkdownFormattingBridge["markdownFormatting"]>;

/** Stands in for the desktop process, which asks for a target and sends the chosen action. */
export function stubMarkdownFormattingBridge() {
  const editors = new Set<Parameters<Bridge["register"]>[0]>();
  vi.stubGlobal("desktopBridge", {
    markdownFormatting: {
      register: (editor: Parameters<Bridge["register"]>[0]) => {
        editors.add(editor);
        return () => editors.delete(editor);
      },
    },
  });
  return {
    editors,
    rightClick(element: Element): MarkdownFormatTarget | null {
      const event = { bubbles: true, cancelable: true, composed: true };
      element.dispatchEvent(new MouseEvent("contextmenu", event));
      let target: MarkdownFormatTarget | null = null;
      for (const editor of editors) target ??= editor.getTarget();
      return target;
    },
    choose(action: MarkdownMenuAction): void {
      for (const editor of editors) editor.apply(action);
    },
  };
}
