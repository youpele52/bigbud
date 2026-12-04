import type { RemoteBackendDeploymentStatus } from "@bigbud/contracts/server/remoteBackendDeployment.ts";
import type { RemoteBackendDetails } from "@bigbud/contracts/server/remoteBackendManagement.ts";
import type { RemoteBackendRelayProfile } from "@bigbud/contracts/server/remoteBackendRelay.ts";

import { findRemoteBackendProfile } from "../remote-backend/RemoteBackendInstall.logic";
import { remoteBackendDetailsLine } from "../remote-backend/RemoteBackendManage.logic";
import type { RemoteAgentHost } from "./RemoteAgentManagementSection.logic";

export const REMOTE_BACKEND_EXPLAINER =
  "Run bigbud itself on your server so threads keep working when your computer is off.";
export const REMOTE_BACKEND_CONNECT_TO_SET_UP = "Disconnected · Connect to set up";
export const REMOTE_BACKEND_CONNECT_TO_MANAGE = "Disconnected · Connect to manage";

export interface RemoteBackendRow {
  readonly key: string;
  readonly label: string;
  /** The saved workspace host; null for an installed backend no saved workspace points at. */
  readonly host: RemoteAgentHost | null;
  readonly profile: RemoteBackendRelayProfile | null;
  /** Version, run state and boot choice; null when not installed or details are unavailable. */
  readonly details: RemoteBackendDetails | null;
}

/** One row per saved host, matched to its installed profile by host identity (host or alias,
 * user and port), then any unmatched profile. */
export function buildRemoteBackendRows(
  hosts: ReadonlyArray<RemoteAgentHost>,
  profiles: ReadonlyArray<RemoteBackendRelayProfile>,
  details: ReadonlyArray<RemoteBackendDetails> | null = null,
): RemoteBackendRow[] {
  const matched = new Set<string>();
  const detailsOf = (profile: RemoteBackendRelayProfile | null) =>
    (profile && details?.find((entry) => entry.profileId === profile.profileId)) ?? null;
  const rows = hosts.map((host): RemoteBackendRow => {
    const profile = findRemoteBackendProfile(profiles, details, host.target);
    if (profile) matched.add(profile.profileId);
    return { key: host.target, label: host.hostLabel, host, profile, details: detailsOf(profile) };
  });
  for (const profile of profiles) {
    if (matched.has(profile.profileId)) continue;
    rows.push({
      key: profile.profileId,
      label: profile.label,
      host: null,
      profile,
      details: detailsOf(profile),
    });
  }
  return rows;
}

export interface RemoteBackendRowView {
  readonly kind: "install" | "installed";
  readonly status: string;
  readonly connected: boolean;
  /** Short reason the row's action is disabled, or null when it can run. */
  readonly disabledReason: string | null;
}

/** Read-only row state: installed or not (plus this session's install result). */
export function remoteBackendRowView(
  row: RemoteBackendRow,
  sessionResult: RemoteBackendDeploymentStatus | undefined,
): RemoteBackendRowView {
  const connected = row.host?.connected ?? true;
  if (row.profile) {
    const status = row.details
      ? remoteBackendDetailsLine(row.details)
      : sessionResult === "enabled"
        ? "Installed · starts when the server boots"
        : sessionResult === "started"
          ? "Installed · running until the server restarts"
          : "Installed";
    return {
      kind: "installed",
      status,
      connected,
      disabledReason: connected ? null : REMOTE_BACKEND_CONNECT_TO_MANAGE,
    };
  }
  return {
    kind: "install",
    status: "Not installed",
    connected,
    disabledReason: connected ? null : REMOTE_BACKEND_CONNECT_TO_SET_UP,
  };
}
