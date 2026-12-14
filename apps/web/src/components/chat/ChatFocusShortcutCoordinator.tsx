import { useEffect } from "react";

import {
  focusActiveBrowserLocation,
  focusContextualChatTarget,
  hasOpenChatModal,
} from "~/lib/chatFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import {
  registerWindowShortcutHandler,
  resolveShortcutCommandForEvent,
} from "~/components/keybindings/shortcutDispatchCoordinator";
import { useServerKeybindings } from "~/rpc/serverState";
import { useCommandPaletteStore } from "~/stores/ui";

const FOCUS_BROWSER_LOCATION_ACTION = "focus-browser-location";

export function ChatFocusShortcutCoordinator() {
  const keybindings = useServerKeybindings();
  const commandPaletteOpen = useCommandPaletteStore((state) => state.open);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || commandPaletteOpen || hasOpenChatModal()) return;

      const command = resolveShortcutCommandForEvent(event, keybindings, {
        context: { terminalFocus: isTerminalFocused() },
      });
      if (command !== "chat.focus" || !focusContextualChatTarget()) return;

      event.preventDefault();
      event.stopPropagation();
    };

    const onMenuAction = window.desktopBridge?.onMenuAction;
    const unsubscribe =
      typeof onMenuAction === "function"
        ? onMenuAction((action) => {
            if (
              action === FOCUS_BROWSER_LOCATION_ACTION &&
              !commandPaletteOpen &&
              !hasOpenChatModal()
            ) {
              focusActiveBrowserLocation();
            }
          })
        : undefined;

    const unregister = registerWindowShortcutHandler(onKeyDown);
    return () => {
      unregister();
      unsubscribe?.();
    };
  }, [commandPaletteOpen, keybindings]);

  return null;
}
