import { useSyncExternalStore } from "react";
import {
  resolveWorkspaceKind,
  resolveWorkspaceKindStatus,
  type RemoteReachability,
  type WorkspaceKind,
  type WorkspaceKindStatus,
} from "@bigbud/shared/workspaceKind";

import type { AppCheckStatus } from "../../lib/checkStatus";
import { isBoundBackendWindow, subscribeBackendScope } from "../../rpc/backendScope.state";
import { useWsConnectionStatus } from "../../rpc/wsConnectionState";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";

/** `paused` is a user-initiated disconnect; `disconnected` is a failed or unverified connection. */
export function resolveRemoteWorkspaceConnectionState(input: {
  checkStatus: AppCheckStatus | undefined;
  isVerified: boolean;
  isUserDisconnected: boolean;
  /** Before the server's disconnect list loads, an unverified target is shown as connecting. */
  disconnectedTargetsLoaded: boolean;
}): RemoteReachability {
  if (input.isUserDisconnected) return "paused";
  if (!input.disconnectedTargetsLoaded && !input.isVerified && input.checkStatus !== "verified") {
    return "connecting";
  }
  if (input.checkStatus === "checking") return "connecting";
  if (input.isVerified || input.checkStatus === "verified") return "connected";
  return "disconnected";
}

const REACHABILITY_LABELS: Record<RemoteReachability, string> = {
  connected: "Connected",
  connecting: "Connecting",
  disconnected: "Unavailable",
  paused: "Disconnected",
};

export interface WorkspaceKindState {
  readonly kind: WorkspaceKind;
  readonly status: WorkspaceKindStatus;
  /** Detail for `data-connection-state`, or null for a local project. */
  readonly connectionState: RemoteReachability | null;
  readonly statusLabel: string | null;
}

/** One SSH target's reachability, from the published connection states (and user disconnects). */
export function useRemoteReachability(targetId: string): RemoteReachability {
  const checkStatus = useRemoteAccessStore(
    (store) => store.executionTargetChecks[targetId]?.status,
  );
  const isVerified = useRemoteAccessStore(
    (store) => store.verifiedExecutionTargetIds[targetId] === true,
  );
  const isUserDisconnected = useRemoteAccessStore(
    (store) => store.disconnectedExecutionTargetIds[targetId] === true,
  );
  const disconnectedTargetsLoaded = useRemoteAccessStore(
    (store) => store.disconnectedTargetsLoaded,
  );
  return resolveRemoteWorkspaceConnectionState({
    checkStatus,
    isVerified,
    isUserDisconnected,
    disconnectedTargetsLoaded,
  });
}

/** Kind and status of one workspace from existing state: remote access checks for SSH
 * workspaces, and this window's backend connection for a bound remote-backend window. */
export function useWorkspaceKindState(
  workspaceExecutionTargetId: string | null | undefined,
): WorkspaceKindState {
  const bound = useSyncExternalStore(
    subscribeBackendScope,
    isBoundBackendWindow,
    isBoundBackendWindow,
  );
  const backendConnected = useWsConnectionStatus().phase === "connected";
  const kind = resolveWorkspaceKind({ workspaceExecutionTargetId, isBoundBackendWindow: bound });
  const reachability = useRemoteReachability(workspaceExecutionTargetId ?? "local");
  if (kind === "local") {
    return { kind, status: "none", connectionState: null, statusLabel: null };
  }
  if (kind === "remote") {
    return {
      kind,
      status: resolveWorkspaceKindStatus({ kind, reachability }),
      connectionState: reachability,
      statusLabel: REACHABILITY_LABELS[reachability],
    };
  }
  return {
    kind,
    status: resolveWorkspaceKindStatus({ kind, backendConnected }),
    connectionState: backendConnected ? "connected" : "disconnected",
    statusLabel: backendConnected ? "Remote backend connected" : "Remote backend not connected",
  };
}
