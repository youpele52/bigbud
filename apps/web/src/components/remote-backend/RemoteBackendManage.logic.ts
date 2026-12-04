import type {
  RemoteBackendDetails,
  RemoteBackendRunState,
  RemoteBackendStopResult,
} from "@bigbud/contracts/server/remoteBackendManagement.ts";

import { getWsRpcClient } from "../../rpc/wsRpcClient";

/**
 * Backend details for Settings and the workspace dialog. `check` false answers from what the
 * local backend knows (no SSH); true re-reads every host, a profile id re-reads only that host.
 * A failure resolves null so callers fall back to label matching instead of hiding installs.
 */
export async function loadRemoteBackendDetails(
  check: boolean | string,
): Promise<readonly RemoteBackendDetails[] | null> {
  try {
    const result = await getWsRpcClient().server.getRemoteBackendDetails(
      typeof check === "string" ? { refresh: true, profileId: check } : { refresh: check },
    );
    return result.backends;
  } catch {
    return null;
  }
}

const RUN_STATE_LABEL: Record<RemoteBackendRunState, string> = {
  running: "Running",
  starting: "Starting",
  stopped: "Stopped",
  "needs-repair": "Needs repair",
  "not-installed": "No longer on the server",
  unknown: "Status not checked",
};

/** One line: version, run state and boot choice, e.g. `v0.4.1 · Running · Starts at boot`. */
export function remoteBackendDetailsLine(details: RemoteBackendDetails): string {
  const state =
    details.runState === "unknown" && details.checkedAt
      ? "Status unknown"
      : RUN_STATE_LABEL[details.runState];
  const boot = details.bootEnabled ? "Starts when the server boots" : "Doesn't start at boot";
  return `v${details.version} · ${state} · ${boot}`;
}

/** When the host was last checked, or why that check failed. */
export function remoteBackendCheckDescription(
  details: RemoteBackendDetails | null,
  now: number = Date.now(),
): string {
  const base = "Checks over SSH whether bigbud is running on this server.";
  if (!details?.checkedAt) return base;
  if (details.checkMessage) return `${base} Last check failed: ${details.checkMessage}`;
  const minutes = Math.max(0, Math.round((now - Date.parse(details.checkedAt)) / 60_000));
  return `${base} Last checked ${minutes < 1 ? "just now" : `${minutes} min ago`}.`;
}

/** Stop is offered only while the backend may be running. */
export function canStopRemoteBackend(details: RemoteBackendDetails | null): boolean {
  return details === null || !["stopped", "not-installed"].includes(details.runState);
}

export const REMOTE_BACKEND_STOP_DESCRIPTION =
  "Stops bigbud on this server. Its running chats and terminals end; data and the boot setting are kept.";

interface StopToast {
  readonly type: "success" | "warning" | "error";
  readonly title: string;
  readonly description?: string;
}

/** Green when the host reports it stopped; amber when the follow-up check could not confirm. */
export function remoteBackendStopToast(
  hostLabel: string,
  result: RemoteBackendStopResult,
): StopToast {
  return result.runState === "stopped"
    ? { type: "success", title: `Stopped the remote backend on ${hostLabel}` }
    : {
        type: "warning",
        title: `Asked the remote backend on ${hostLabel} to stop`,
        description: "bigbud could not confirm it stopped. Check its status again shortly.",
      };
}

export function remoteBackendStopFailureToast(hostLabel: string, error: unknown): StopToast {
  const code = (error as { code?: unknown } | null)?.code;
  const raw = (error as { message?: unknown } | null)?.message;
  const description =
    typeof raw === "string" && raw.trim() ? raw : "The remote backend could not be stopped.";
  return code === "not-installed"
    ? { type: "warning", title: `No remote backend on ${hostLabel}`, description }
    : { type: "error", title: `Couldn't stop the remote backend on ${hostLabel}`, description };
}
