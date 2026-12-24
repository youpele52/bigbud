import type {
  RemoteBackendDetailsInput,
  RemoteBackendDetailsResult,
} from "@bigbud/contracts/server/remoteBackendManagement.ts";
import { fingerprint, program, type Installation } from "./inventory.ts";

/** The cached-details read only; callers cannot give this adapter an SSH/control operation. */
export interface RemoteBackendInventorySource {
  readonly getRemoteBackendDetails: (
    input: RemoteBackendDetailsInput,
    signal: AbortSignal,
  ) => Promise<RemoteBackendDetailsResult>;
}

const runStateLabel = (state: RemoteBackendDetailsResult["backends"][number]["runState"]) => {
  switch (state) {
    case "running":
      return "Running";
    case "starting":
      return "Starting";
    case "stopped":
      return "Stopped";
    case "needs-repair":
      return "Needs repair";
    case "not-installed":
      return "Not installed";
    case "unknown":
      return "Status unknown";
  }
};

function installation(backend: RemoteBackendDetailsResult["backends"][number]): Installation {
  const host = `${backend.host.user ? `${backend.host.user}@` : ""}${backend.host.host}${
    backend.host.port ? `:${backend.host.port}` : ""
  }`;
  const deployedVersion = `Last deployed ${backend.version}`;
  return {
    evidence: fingerprint(
      "managed-remote-backend",
      backend.profileId,
      backend.executionTargetId,
      backend.version,
      backend.host,
    ),
    program: program(`managed-backend:${backend.profileId}`, "Managed remote backend", {
      category: "managed",
      host,
      installer: "bigbud managed backend",
      status: `${runStateLabel(backend.runState)} · ${deployedVersion}`,
      lastChecked: backend.checkedAt ? Date.parse(backend.checkedAt) : null,
      canToggle: false,
      canUpdate: false,
      reason:
        "Updates are manual-only until a non-interrupting activation path is proven. Use the existing backend update flow, which preserves authority, drain, backup and consent checks.",
    }),
  };
}

/**
 * Lists only locally persisted managed-backend profiles and cached status. `refresh: false` is a
 * safety boundary: this inventory never initiates SSH or implies authorization to update a host.
 */
export async function managedBackendInventory(
  source: RemoteBackendInventorySource | undefined,
): Promise<Installation[]> {
  if (!source) return [];
  const { backends } = await source.getRemoteBackendDetails(
    { refresh: false },
    new AbortController().signal,
  );
  return backends.map(installation);
}
