import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import type { WorkspaceRouteSupport } from "./WorkspaceRouteSupport.ts";
import type { WorkspaceNativeSandboxPlatform } from "./WorkspaceNativeSandbox.ts";
import { type LinuxSandboxState, linuxSandboxState } from "./WorkspaceNativeSandbox.linux.probe.ts";
import { sandboxIsolationSupport } from "./WorkspaceNativeSandbox.probe.ts";

/** The desktop app's Electron, whose Node mode runs private Pi (`apps/desktop` pins it). */
export const PI_LINUX_ELECTRON = "40.6.0";

/**
 * The provider route on Linux follows the launcher's own qualification probe (phase
 * L1). A qualified probe offers the providers with a Linux launch path on a
 * supported architecture. Each was verified offline under the launcher with its
 * pid-only `/proc` (phase L1 status, 2026-12-20). Pi needs the desktop app's exact
 * Electron in Node mode; a headless backend has no qualified runtime for it.
 */
export function linuxIsolationSupport(
  current: LinuxSandboxState,
  provider?: WorkspaceIsolationProvider,
  arch: string = process.arch,
  electron: string | undefined = process.versions.electron,
): WorkspaceRouteSupport {
  if (current.kind !== "probed" || !current.qualified)
    return sandboxIsolationSupport("Linux", "L1", current);
  if (arch !== "x64" && arch !== "arm64")
    return {
      supported: false,
      reason: "platform-unsupported",
      detail: `The Linux sandbox launcher is built only for x64 and arm64, not ${arch}.`,
    };
  if (!provider)
    return {
      supported: false,
      reason: "provider-unqualified",
      detail: "The Linux sandbox qualified on this host, but no provider was named (phase L1).",
    };
  if (provider === "pi" && electron !== PI_LINUX_ELECTRON)
    return {
      supported: false,
      reason: "provider-unqualified",
      detail: `Private Pi on Linux runs only in the desktop app's Electron ${PI_LINUX_ELECTRON} Node; this backend has ${electron ? `Electron ${electron}` : "no Electron"} (phase L1).`,
    };
  return { supported: true };
}

export const linuxNativeSandbox: WorkspaceNativeSandboxPlatform = {
  platform: "linux",
  isolationSupport: (arch, provider) => linuxIsolationSupport(linuxSandboxState(), provider, arch),
  ownerAttestation: {
    supported: false,
    reason: "platform-unsupported",
    detail: "Linux owners are not yet qualified for direct workspace turns (phases L1 and L2).",
  },
  verificationParser: () => false,
};
