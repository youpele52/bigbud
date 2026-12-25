import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { useSlowRpcAckRequests } from "../rpc/requestLatencyState";
import { getWsConnectionUiState, useWsConnectionStatus } from "../rpc/wsConnectionState";
import { describeSlowRequests } from "./SlowRpcAckToastCoordinator.logic";
import { toastManager } from "./ui/toast";

export const SLOW_RPC_ACK_TOAST_CONDITION = "slow-rpc-ack";

export function SlowRpcAckToastCoordinator() {
  const slowRequests = useSlowRpcAckRequests();
  const status = useWsConnectionStatus();
  const navigate = useNavigate();
  const toastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);

  useEffect(() => {
    if (getWsConnectionUiState(status) !== "connected" || slowRequests.length === 0) {
      if (toastIdRef.current) toastManager.close(toastIdRef.current);
      toastIdRef.current = null;
      return;
    }
    // An ongoing condition: the shared toast policy auto-dismisses it and keeps a
    // dismissed notice quiet for a cool-down even though the count keeps changing.
    const { title, description, waitsOnGitRemote } = describeSlowRequests(slowRequests);
    const toast = {
      data: { conditionKey: SLOW_RPC_ACK_TOAST_CONDITION },
      description,
      timeout: 0,
      title,
      // The Connection section shows whether bigbud itself is busy; it says nothing about a remote.
      // Set explicitly either way, since an update keeps the fields it does not mention.
      actionProps: waitsOnGitRemote
        ? undefined
        : {
            children: "Connection details",
            onClick: () => void navigate({ to: "/settings/about" }),
          },
      type: "warning" as const,
    };
    if (toastIdRef.current) toastManager.update(toastIdRef.current, toast);
    else toastIdRef.current = toastManager.add(toast);
  }, [navigate, slowRequests, status]);

  return null;
}
