import type { ReactNode } from "react";
import { SettingsIcon } from "lucide-react";
import { MenuItem } from "../../ui/menu";
import { requestCopilotSetup, useCopilotRuntime } from "../../../hooks/useCopilotRuntime";
import { useOpenCopilotSettings } from "./copilotRuntime.settingsNavigation";

/**
 * Rendered only while Copilot is unavailable. An incompatible runtime routes to provider
 * settings; a missing one keeps the setup prompt. Otherwise `fallback` renders unchanged.
 */
export function CopilotSetupMenuItem({
  className,
  missing = true,
  fallback = null,
}: {
  className?: string | undefined;
  /** Whether the snapshot reports Copilot as not installed (the setup prompt case). */
  missing?: boolean;
  fallback?: ReactNode;
}) {
  const { data: runtime } = useCopilotRuntime();
  const openSettings = useOpenCopilotSettings();
  if (runtime?.available && runtime.compatibility === "incompatible") {
    if (!openSettings) {
      return (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          Update GitHub Copilot in desktop or web Providers settings.
        </p>
      );
    }
    return (
      <MenuItem className={className} onClick={openSettings}>
        <SettingsIcon aria-hidden="true" />
        <span>Fix Copilot setup</span>
      </MenuItem>
    );
  }
  if (!missing) return fallback;
  return (
    <MenuItem className={className} onClick={requestCopilotSetup}>
      <SettingsIcon aria-hidden="true" />
      <span>Set up GitHub Copilot</span>
    </MenuItem>
  );
}
