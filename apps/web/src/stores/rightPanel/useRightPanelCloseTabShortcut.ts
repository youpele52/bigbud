import { useEffect } from "react";

import { isTerminalFocused } from "~/lib/terminalFocus";
import {
  registerWindowShortcutHandler,
  resolveShortcutCommandForEvent,
} from "~/components/keybindings/shortcutDispatchCoordinator";
import { useServerKeybindings } from "~/rpc/serverState";

import { closeActiveRightPanelTab } from "./rightPanel.closeActiveTab";

export function useRightPanelCloseTabShortcut(): void {
  const keybindings = useServerKeybindings();

  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      const command = resolveShortcutCommandForEvent(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
        },
      });

      if (command !== "rightPanel.closeTab") return;

      event.preventDefault();
      event.stopPropagation();
      closeActiveRightPanelTab();
    };

    return registerWindowShortcutHandler(onWindowKeyDown);
  }, [keybindings]);
}
