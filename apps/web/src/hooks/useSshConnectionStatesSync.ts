import type { SshConnectionStateEvent } from "@bigbud/contracts/server/server.sshConnectionState";
import { useEffect } from "react";

import { nameSshTargetNow } from "../components/remote/SshTargetLine.target";
import { forgetRemoteInventory } from "../components/terminal/remoteTerminalInventory.cache";
import { toastManager } from "../components/ui/toast";
import {
  keepSignInPrompt,
  sshConnectionCheck,
  sshConnectionReasonText,
  sshConnectionToastKey,
  sshConnectionToastTitle,
} from "../lib/sshConnectionState.logic";
import { readNativeApi } from "../rpc/nativeApi";
import { getWsRpcClient } from "../rpc/wsRpcClient";
import { useRemoteAccessStore } from "../stores/remoteAccess/remoteAccess.store";

/** Open disconnected toasts by host+reason; closed when the host connects again. */
const openToasts = new Map<string, ReturnType<typeof toastManager.add>>();

const hostName = (executionTargetId: string) => nameSshTargetNow(executionTargetId, "The SSH host");

function closeHostToasts(executionTargetId: string) {
  for (const [key, id] of openToasts) {
    if (!key.startsWith(`${executionTargetId}|`)) continue;
    toastManager.close(id);
    openToasts.delete(key);
  }
}

/**
 * At most one toast per host and reason, only for `disconnected` (the sign-in prompt is the
 * one surface for `needsCredential`), and none while an access check or sign-in for that host
 * is already showing its own result.
 */
function toastOnce(event: SshConnectionStateEvent) {
  if (event.phase === "connected" || event.phase === "connecting")
    return closeHostToasts(event.executionTargetId);
  if (event.phase !== "disconnected") return;
  const key = sshConnectionToastKey(event);
  if (key === null || openToasts.has(key)) return;
  const access = useRemoteAccessStore.getState();
  if (access.pendingAction?.executionTargetId === event.executionTargetId) return;
  const id = toastManager.add({
    type: "error",
    title: sshConnectionToastTitle(event, hostName(event.executionTargetId)),
    description: sshConnectionReasonText(event.reason),
    timeout: 0,
    actionProps: {
      children: "Reconnect",
      onClick: () => {
        closeHostToasts(event.executionTargetId);
        void readNativeApi()
          ?.server.connectExecutionTarget({ executionTargetId: event.executionTargetId })
          .catch(() => undefined);
      },
    },
  });
  openToasts.set(key, id);
}

/** Applies one server state to the remote access status every surface reads. */
export function applySshConnectionState(event: SshConnectionStateEvent): void {
  if (event.phase === "disconnected") forgetRemoteInventory(event.executionTargetId);
  const store = useRemoteAccessStore.getState();
  // The user's own Disconnect keeps its paused status.
  if (store.disconnectedExecutionTargetIds[event.executionTargetId]) return;
  const { check, verified } = sshConnectionCheck(event);
  const previous = store.executionTargetChecks[event.executionTargetId];
  const kept = keepSignInPrompt(event.phase, previous, check);
  store.setExecutionTargetCheck(event.executionTargetId, kept);
  if (verified === true) store.markExecutionTargetVerified(event.executionTargetId);
  else if (verified === false) store.clearExecutionTargetVerified(event.executionTargetId);
  toastOnce(event);
}

/** Test-only reset of the toast bookkeeping. */
export function resetSshConnectionToastsForTest(): void {
  openToasts.clear();
}

/** Follows the server's per-host SSH connection states for the app's lifetime. */
export function useSshConnectionStatesSync(): void {
  useEffect(() => {
    try {
      return getWsRpcClient().server.subscribeSshConnectionStates(applySshConnectionState);
    } catch {
      return undefined;
    }
  }, []);
}
