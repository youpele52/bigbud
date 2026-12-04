import type { Project } from "../../models/types";
import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import { WorkspaceKindIcon } from "./WorkspaceKindIcon";

/** Workspace kind icon for a project row in pickers and menus. */
export function ProjectLocationIcon({
  className,
  project,
}: {
  className?: string;
  project: Project | null | undefined;
}) {
  return (
    <WorkspaceKindIcon
      {...(className ? { className } : {})}
      workspaceExecutionTargetId={project ? resolveWorkspaceExecutionTargetId(project) : null}
    />
  );
}
