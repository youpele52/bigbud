import type { WorkspaceNativeSandboxPlatform } from "./WorkspaceNativeSandbox.ts";
import { sandboxIsolationSupport } from "./WorkspaceNativeSandbox.probe.ts";
import { windowsSandboxState } from "./WorkspaceNativeSandbox.windows.probe.ts";

// The provider route follows the AppContainer launcher's own probe (phase W3). The
// owner stays refused until the Windows scoped owner is wired and qualified (phase W1).
// Never a weaker launcher.
export const windowsNativeSandbox: WorkspaceNativeSandboxPlatform = {
  platform: "win32",
  isolationSupport: () => sandboxIsolationSupport("Windows", "W3", windowsSandboxState()),
  ownerAttestation: {
    supported: false,
    reason: "platform-unsupported",
    detail: "Windows owners are not yet qualified for direct workspace turns (phase W1).",
  },
  verificationParser: () => false,
};
