/* Router-free so the search index and other plain modules can name anchors. */
/**
 * Deep-link targets reached as `/settings/<page>#<id>` like the existing
 * `#text-generation-model` link (`AiSettingsSection`, `MetadataWarningToastCoordinator`).
 * The remote sections live on Settings › Remote; the others on Settings › AI.
 */
export const SETTINGS_ANCHORS = {
  searchThisComputer: "search-this-computer",
  fileAccessPermissionLevel: "file-access-permission-level",
  remoteAgents: "remote-agents",
  remoteBackend: "remote-backend",
} as const;
export type SettingsAnchorId = (typeof SETTINGS_ANCHORS)[keyof typeof SETTINGS_ANCHORS];
