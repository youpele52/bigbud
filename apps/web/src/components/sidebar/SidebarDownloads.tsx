import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { SidebarCopilotRuntime } from "./SidebarCopilotRuntime";
import { SettingsMaintenanceLink } from "../settings/SettingsMaintenanceLink";

/** Identical download placement in chat and Settings; each job keeps independent state/actions. */
export function SidebarDownloads() {
  return (
    <>
      <SidebarUpdatePill />
      <SidebarCopilotRuntime />
      <div className="px-2 pt-1">
        <SettingsMaintenanceLink label="Maintenance" />
      </div>
    </>
  );
}
