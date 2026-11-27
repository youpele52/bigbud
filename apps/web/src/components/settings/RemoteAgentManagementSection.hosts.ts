import { useEffect } from "react";

import { loadAllProjectCatalog } from "../../routes/-__root.bounded-bootstrap.projects";
import { readNativeApi } from "../../rpc/nativeApi";
import { useStore } from "../../stores/main/main.store";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { buildRemoteAgentHosts, type RemoteAgentHost } from "./RemoteAgentManagementSection.logic";

/** Saved remote hosts with their connection state; shared by Remote agents and Remote backend.
 * Reads the stores only and never opens SSH. The remote project catalog loads in pages (the
 * sidebar shows "load more"), so this loads the rest once: every saved host must be listed. */
export function useRemoteAgentHosts(): RemoteAgentHost[] {
  useEffect(() => {
    const api = readNativeApi();
    if (api?.orchestration) void loadAllProjectCatalog({ api, scope: "remote" }).catch(() => {});
  }, []);
  const projects = useStore((state) => state.projects);
  const disconnectedExecutionTargetIds = useRemoteAccessStore(
    (state) => state.disconnectedExecutionTargetIds,
  );
  const verifiedExecutionTargetIds = useRemoteAccessStore(
    (state) => state.verifiedExecutionTargetIds,
  );
  const executionTargetChecks = useRemoteAccessStore((state) => state.executionTargetChecks);
  const remoteConnections = useRemoteAccessStore((state) => state.remoteConnections);
  return buildRemoteAgentHosts(projects, {
    disconnectedExecutionTargetIds,
    verifiedExecutionTargetIds,
    executionTargetChecks,
    remoteConnections,
  });
}
