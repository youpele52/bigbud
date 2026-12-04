import type { RemoteBackendDeploymentStatus } from "@bigbud/contracts/server/remoteBackendDeployment.ts";
import type { RemoteBackendDetails } from "@bigbud/contracts/server/remoteBackendManagement.ts";
import type { RemoteBackendRelayProfile } from "@bigbud/contracts/server/remoteBackendRelay.ts";

import { isWindowsPlatform } from "../../lib/utils";
import { parseRemoteExecutionTarget } from "../sidebar/Sidebar.remoteWorkspaces.logic";

/** No in-app guide covers every server prerequisite yet, so "Learn more" points at the docs. */
export const REMOTE_BACKEND_SETUP_DOCS_URL = "https://bigbud.app/docs/#using-bigbud";

export type RemoteBackendNoticeTone = "info" | "success" | "warning" | "error";

/** Same shape as the Remote agents notice so both render through `RemoteAgentNotice`. */
export interface RemoteBackendNotice {
  readonly hostLabel: string;
  readonly tone: RemoteBackendNoticeTone;
  readonly message: string;
}

/** Why this window cannot install or open a remote backend, or `available`. */
export type RemoteBackendAvailability = "available" | "windows" | "bound-window" | "not-desktop";

export const REMOTE_BACKEND_UNAVAILABLE_MESSAGE: Record<
  Exclude<RemoteBackendAvailability, "available">,
  string
> = {
  windows: "Not available on Windows yet.",
  "bound-window":
    "Install and open remote backends from the main bigbud window. Updates for this backend are in Settings › About.",
  "not-desktop": "Remote backends need the bigbud desktop app.",
};

export function resolveRemoteBackendAvailability(input: {
  readonly platform: string;
  readonly isBoundWindow: boolean;
  readonly canOpenWindow: boolean;
}): RemoteBackendAvailability {
  // The backend runs on Linux servers; a Windows client is not supported yet.
  if (isWindowsPlatform(input.platform)) return "windows";
  if (input.isBoundWindow) return "bound-window";
  if (!input.canOpenWindow) return "not-desktop";
  return "available";
}

/** The label the local backend gives a deployed profile: `user@host`, or `host` (WP-3A). Only
 * a fallback match key now: it drops the port, so two backends on one host would collide. */
export function remoteBackendProfileLabel(executionTargetId: string): string | null {
  const parsed = parseRemoteExecutionTarget(executionTargetId);
  if (!parsed) return null;
  return parsed.username ? `${parsed.username}@${parsed.host}` : parsed.host;
}

/** `user@host:port` with the SSH default port filled in; `host` is the saved host or alias. */
export function remoteBackendHostKey(identity: {
  readonly host: string;
  readonly user?: string | null | undefined;
  readonly port?: string | null | undefined;
}): string {
  const user = identity.user ? `${identity.user}@` : "";
  return `${user}${identity.host}:${identity.port || "22"}`;
}

function targetHostKey(executionTargetId: string): string | null {
  const parsed = parseRemoteExecutionTarget(executionTargetId);
  return parsed
    ? remoteBackendHostKey({ host: parsed.host, user: parsed.username, port: parsed.port })
    : null;
}

export function findRemoteBackendDetails(
  details: ReadonlyArray<RemoteBackendDetails>,
  executionTargetId: string,
): RemoteBackendDetails | null {
  const key = targetHostKey(executionTargetId);
  if (key === null) return null;
  return details.find((entry) => remoteBackendHostKey(entry.host) === key) ?? null;
}

/**
 * The installed profile for a saved host, matched by host identity (host or alias, user and
 * port) from the backend details. Without details (an older or failing local backend) it falls
 * back to the `user@host` label.
 */
export function findRemoteBackendProfile(
  profiles: ReadonlyArray<RemoteBackendRelayProfile>,
  details: ReadonlyArray<RemoteBackendDetails> | null,
  executionTargetId: string,
): RemoteBackendRelayProfile | null {
  if (details) {
    const match = findRemoteBackendDetails(details, executionTargetId);
    return match
      ? (profiles.find((profile) => profile.profileId === match.profileId) ?? null)
      : null;
  }
  const label = remoteBackendProfileLabel(executionTargetId);
  return label === null ? null : (profiles.find((profile) => profile.label === label) ?? null);
}

/** Errors after which a retry must start a new request instead of re-joining the same one. */
const FINAL_SETUP_ERROR_CODES = new Set([
  "approval-required",
  "invalid-target",
  "unsupported-host",
  "host-changed",
  "conflict",
  "graph-unavailable",
  "hash-mismatch",
  "setup-failed",
]);

/** A lost reply, `busy` or `unavailable` may still finish remotely: keep the request id. */
export function isFinalSetupError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && FINAL_SETUP_ERROR_CODES.has(code);
}

export function remoteBackendInstallingNotice(hostLabel: string): RemoteBackendNotice {
  return {
    hostLabel,
    tone: "info",
    message: "Installing the remote backend. This can take a few minutes.",
  };
}

export function remoteBackendInstallFailureNotice(
  hostLabel: string,
  error: unknown,
): RemoteBackendNotice {
  const raw = (error as { message?: unknown } | null)?.message;
  const message = typeof raw === "string" && raw.trim() ? raw : null;
  return {
    hostLabel,
    tone: "error",
    message: message ?? "The remote backend could not be installed. Try again.",
  };
}

export function remoteBackendInstallSuccessNotice(
  hostLabel: string,
  status: RemoteBackendDeploymentStatus,
): RemoteBackendNotice {
  return {
    hostLabel,
    tone: "success",
    message:
      status === "enabled"
        ? "The remote backend is running and starts when the server boots."
        : "The remote backend is running until the server restarts.",
  };
}
