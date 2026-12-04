import { WorkspaceKindIcon } from "../project/WorkspaceKindIcon";
import { SIDEBAR_COMPACT_ICON_SIZE_CLASS } from "./Sidebar.iconSizes";

/** Sidebar Remote Workspaces row icon, labelled with the workspace's connection status. */
export function SidebarRemoteWorkspaceStatusIcon({
  executionTargetId,
  remoteTargetLabel,
}: {
  executionTargetId: string;
  remoteTargetLabel: string | null;
}) {
  return (
    <WorkspaceKindIcon
      className={`${SIDEBAR_COMPACT_ICON_SIZE_CLASS} text-muted-foreground/80`}
      label={remoteTargetLabel ?? executionTargetId}
      workspaceExecutionTargetId={executionTargetId}
    />
  );
}
