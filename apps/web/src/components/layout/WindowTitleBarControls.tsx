import { useLocation } from "@tanstack/react-router";

import { cn } from "~/lib/utils";
import { SettingsHistoryButtons } from "../settings/SettingsHistoryButtons";
import { useSidebar } from "../ui/sidebar";
import { WindowSidebarToggle } from "./WindowSidebarToggle";
import {
  WINDOW_SETTINGS_HISTORY_AFTER_TOGGLE_POSITION_CLASS,
  WINDOW_SIDEBAR_TOGGLE_POSITION_CLASS,
} from "./windowChrome";

/**
 * The desktop controls beside the traffic lights. Settings shows back/forward there instead of the
 * sidebar toggle, which returns only while the page list is hidden so there is a way to reopen it.
 */
export function WindowTitleBarControls() {
  const onSettings = useLocation({
    select: (location) => location.pathname.startsWith("/settings"),
  });
  const { open, isMobile } = useSidebar();
  const showToggle = !onSettings || !open || isMobile;

  return (
    <>
      {showToggle && <WindowSidebarToggle />}
      {onSettings && (
        <SettingsHistoryButtons
          className={cn(
            "[-webkit-app-region:no-drag]",
            showToggle
              ? WINDOW_SETTINGS_HISTORY_AFTER_TOGGLE_POSITION_CLASS
              : WINDOW_SIDEBAR_TOGGLE_POSITION_CLASS,
          )}
        />
      )}
    </>
  );
}
