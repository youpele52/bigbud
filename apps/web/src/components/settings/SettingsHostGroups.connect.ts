import { beginRemoteExecutionTargetAccessCheck } from "../../hooks/useRemoteExecutionAccessGate.access";
import { isExecutionTargetDisconnected } from "../../stores/remoteAccess/remoteAccess.store";
import { requestConnect } from "../../stores/remoteAccess/remoteTargetActions.connection";
import type { RemoteAgentHost } from "./RemoteAgentManagementSection.logic";

/**
 * Connects a saved host the way the sidebar opens its workspace (`Sidebar.projectActions`): a
 * host the user disconnected reconnects through `requestConnect`; any other runs the access check,
 * which owns the unlock, sign-in and host-trust dialogs. Once verified the host counts as connected.
 */
export function connectRemoteHost(host: RemoteAgentHost): void {
  const project = host.projects[0];
  if (!project) return;
  if (isExecutionTargetDisconnected(host.target)) {
    void requestConnect(project.id);
    return;
  }
  void beginRemoteExecutionTargetAccessCheck({
    executionTargetId: host.target,
    ...(project.cwd ? { cwd: project.cwd } : {}),
  });
}
