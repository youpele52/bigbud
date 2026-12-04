import type { ProjectId } from "@bigbud/contracts";
import { sshWorkspaceRootRefusal } from "@bigbud/shared/remoteWorkspaceRoot";
import { useEffect } from "react";

import type { Project } from "../../../models/types";
import { useStore } from "../../../stores/main";
import { requestRemoteWorkspaceEdit } from "../../sidebar/SidebarRemoteWorkspaceEditBridge";
import { toastManager } from "../../ui/toast";

/** Projects already told about their folder in this session (one notice per workspace). */
const noticed = new Set<string>();

/** The refusal for an SSH workspace whose folder the SSH owner never admits, else null. */
export function refusedSshWorkspaceRoot(project: Project | undefined): string | null {
  if (!project?.cwd) return null;
  const target = project.workspaceExecutionTargetId ?? project.executionTargetId;
  if (!target?.startsWith("ssh:")) return null;
  return sshWorkspaceRootRefusal(project.cwd);
}

/**
 * A workspace saved before roots were validated at a non-normalized folder (for example
 * `/srv/./app`) cannot run anything over SSH. The remote `/` is admitted, so it never gets
 * this notice; any host-side refusal there comes from the host. Opening one of its threads shows one notice with "Choose folder", which
 * opens the workspace's edit dialog; nothing is migrated automatically.
 */
export function useRemoteWorkspaceRootNotice(projectId: ProjectId | undefined): void {
  const project = useStore((state) =>
    projectId ? state.projects.find((entry) => entry.id === projectId) : undefined,
  );
  const refusal = refusedSshWorkspaceRoot(project);
  useEffect(() => {
    if (!project || !refusal || noticed.has(project.id)) return;
    noticed.add(project.id);
    toastManager.add({
      type: "warning",
      title: `${project.name}: choose another folder`,
      description: refusal,
      timeout: 0,
      actionProps: {
        children: "Choose folder",
        onClick: () => requestRemoteWorkspaceEdit(project),
      },
    });
  }, [project, refusal]);
}
