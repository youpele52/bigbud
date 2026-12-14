import type { ResolvedKeybindingsConfig } from "@bigbud/contracts";
import { useEffect } from "react";

import { isTerminalFocused } from "~/lib/terminalFocus";
import {
  registerWindowShortcutHandler,
  resolveShortcutCommandForEvent,
} from "~/components/keybindings/shortcutDispatchCoordinator";

interface UsePlanCardToggleShortcutInput {
  enabled: boolean;
  keybindings: ResolvedKeybindingsConfig;
  terminalOpen: boolean;
  togglePlanCard: () => void;
}

export function usePlanCardToggleShortcut({
  enabled,
  keybindings,
  terminalOpen,
  togglePlanCard,
}: UsePlanCardToggleShortcutInput): void {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        resolveShortcutCommandForEvent(event, keybindings, {
          context: { terminalFocus: isTerminalFocused(), terminalOpen },
        }) !== "planCard.toggle"
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      togglePlanCard();
    };

    return registerWindowShortcutHandler(onWindowKeyDown);
  }, [enabled, keybindings, terminalOpen, togglePlanCard]);
}
