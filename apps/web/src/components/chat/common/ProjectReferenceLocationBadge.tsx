import type { ProjectId } from "@bigbud/contracts";
import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";

import { resolveWorkspaceExecutionTargetId } from "~/lib/providerExecutionTargets";
import type { Project } from "~/models/types/app.types";
import { useProjectById } from "~/stores/main/global-selectors.store";
import { Badge } from "../../ui/badge";

/** Where a dropped project's files live, from its workspace target; `null` when it is unknown here. */
export function projectReferenceLocationLabel(
  project: Pick<Project, "executionTargetId" | "workspaceExecutionTargetId"> | undefined,
): "Local" | "Remote" | null {
  if (!project) return null;
  return isRemoteExecutionTargetId(resolveWorkspaceExecutionTargetId(project)) ? "Remote" : "Local";
}

/** Local/Remote badge for a project reference chip. Renders nothing for an unknown project. */
export function ProjectReferenceLocationBadge(props: { projectId: ProjectId | undefined }) {
  const label = projectReferenceLocationLabel(useProjectById(props.projectId));
  if (!label) return null;
  return (
    <Badge variant="outline" className="shrink-0 text-xs font-normal text-muted-foreground">
      {label}
    </Badge>
  );
}
