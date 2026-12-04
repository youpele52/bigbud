import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { readNativeApi } from "../../rpc/nativeApi";
import { Button } from "../ui/button";
import {
  createRemoteWorkspaceExecutionTargetId,
  type RemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import {
  REMOTE_HOST_PROVIDERS_UNSUPPORTED,
  remoteHostProviderErrorMessage,
  remoteHostProviderRows,
  type RemoteHostProviderCheck,
  type RemoteHostProviderTone,
} from "./SidebarRemoteWorkspaceDialog.remoteProviders.logic";

const TONE: Record<RemoteHostProviderTone, string> = {
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  error: "text-destructive",
};

/**
 * "On the remote host": an explicit check of which provider CLIs the host has, through the SSH
 * owner's bounded `--version` probe. Nothing runs until the user asks; results reset when the
 * host or folder changes.
 */
export function RemoteHostProviderAvailabilityCheck(props: {
  readonly draft: RemoteWorkspaceDraft;
}) {
  const { draft } = props;
  const executionTargetId = useMemo(
    () => (draft.host.trim() ? createRemoteWorkspaceExecutionTargetId(draft) : null),
    [draft],
  );
  const cwd = draft.workspaceRoot.trim();
  const [check, setCheck] = useState<RemoteHostProviderCheck>({ status: "idle" });
  const requestIdRef = useRef(0);

  useEffect(() => {
    requestIdRef.current += 1;
    setCheck({ status: "idle" });
  }, [executionTargetId, cwd]);

  const run = () => {
    const probe = readNativeApi()?.server.probeRemoteHostProviders;
    if (!executionTargetId || !cwd) return;
    if (typeof probe !== "function") {
      setCheck({ status: "error", message: REMOTE_HOST_PROVIDERS_UNSUPPORTED });
      return;
    }
    const requestId = ++requestIdRef.current;
    setCheck({ status: "loading" });
    probe({ executionTargetId, cwd }).then(
      (result) => {
        if (requestId === requestIdRef.current) setCheck({ status: "ready", result });
      },
      (error: unknown) => {
        if (requestId === requestIdRef.current)
          setCheck({ status: "error", message: remoteHostProviderErrorMessage(error) });
      },
    );
  };

  return (
    <div className="space-y-2" data-testid="remote-host-provider-check">
      <Button
        size="sm"
        variant="outline"
        disabled={!executionTargetId || !cwd || check.status === "loading"}
        onClick={run}
      >
        {check.status === "loading" ? "Checking the host…" : "Check providers on this host"}
      </Button>
      {!executionTargetId || !cwd ? (
        <p className="text-muted-foreground text-xs leading-4">
          Enter the host and folder to check which providers it has.
        </p>
      ) : null}
      {check.status === "error" ? (
        <p role="status" className="text-destructive text-xs leading-4">
          {check.message}
        </p>
      ) : null}
      {check.status === "ready" ? (
        <ul role="status" className="space-y-1">
          {remoteHostProviderRows(check.result).map((row) => (
            <li key={row.provider} className={cn("text-xs leading-4", TONE[row.tone])}>
              <span className="font-medium">{row.label}:</span> {row.text}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
