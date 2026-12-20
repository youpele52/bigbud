import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import type { WorkspaceDestinationOwner } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { nativeSandboxFor } from "./WorkspaceNativeSandbox.ts";

/** Typed capability reasons for refusing the direct cross-workspace route. */
export type WorkspaceRouteUnavailableReason =
  | "platform-unsupported"
  | "provider-unqualified"
  | "sandbox-probe-failed"
  | "owner-capability-missing"
  | "session-not-isolated";

export type WorkspaceRouteSupport =
  | { readonly supported: true }
  | {
      readonly supported: false;
      readonly reason: WorkspaceRouteUnavailableReason;
      readonly detail: string;
    };

export interface WorkspaceIsolationHost {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly provider?: WorkspaceIsolationProvider;
}

const unknownPlatform = (platform: string): WorkspaceRouteSupport => ({
  supported: false,
  reason: "platform-unsupported",
  detail: `Workspace isolation has no sandbox for the ${platform} platform.`,
});

/** The single query for whether a provider may be offered an isolated route on this host. */
export function workspaceIsolationSupport({
  platform,
  arch,
  provider,
}: WorkspaceIsolationHost): WorkspaceRouteSupport {
  return nativeSandboxFor(platform)?.isolationSupport(arch, provider) ?? unknownPlatform(platform);
}

/** Whether this backend's local scoped owner can attest a destination for a direct turn. */
export function workspaceOwnerAttestationSupport(
  platform: WorkspaceDestinationOwner["platform"],
): WorkspaceRouteSupport {
  return nativeSandboxFor(platform)?.ownerAttestation ?? unknownPlatform(platform);
}

export const canAttestOwner = (platform: WorkspaceDestinationOwner["platform"]) =>
  workspaceOwnerAttestationSupport(platform).supported;

/** The isolation query for the process this backend runs in. */
export const hostIsolationSupported = (provider: WorkspaceIsolationProvider) =>
  workspaceIsolationSupport({ platform: process.platform, arch: process.arch, provider }).supported;
