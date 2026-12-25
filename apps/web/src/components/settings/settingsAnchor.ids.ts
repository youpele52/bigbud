/* Router-free so the search index and other plain modules can name anchors. */
/**
 * Deep-link targets reached as `/settings/<page>#<id>` like the existing
 * `#text-generation-model` link (`AiSettingsSection`, `MetadataWarningToastCoordinator`).
 * Search lives on Settings › General and the remote sections on Settings › Remote; the others on
 * Settings › AI or Maintenance.
 */
export const SETTINGS_ANCHORS = {
  textGenerationModel: "text-generation-model",
  searchThisComputer: "search-this-computer",
  fileAccessPermissionLevel: "file-access-permission-level",
  macPermissions: "macos-permissions",
  remoteAgents: "remote-agents",
  remoteBackend: "remote-backend",
  maintenanceSchedule: "maintenance-schedule",
  maintenancePrograms: "maintenance-programs",
  maintenanceManaged: "maintenance-managed",
  maintenanceMissing: "maintenance-missing",
  maintenanceRepairs: "maintenance-repairs",
  maintenanceHistory: "maintenance-history",
} as const;
export type SettingsAnchorId = (typeof SETTINGS_ANCHORS)[keyof typeof SETTINGS_ANCHORS];
