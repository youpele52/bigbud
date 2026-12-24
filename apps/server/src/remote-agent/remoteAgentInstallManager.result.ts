import type { RemoteAgentArtifact, RemoteAgentTargetTriple } from "./remoteAgentArtifact.ts";
import type { RemoteAgentInstallPaths } from "./remoteAgentInstall.ts";
import type { RemoteAgentPlatformInfo } from "./remoteAgentPlatform.ts";
import type { remoteAgentRuntimeSummary } from "./remoteAgentStatus.ts";
export interface RemoteAgentInstallResult {
  readonly helperRuntime?: import("./remoteAgentRuntime.ts").RemoteAgentRuntime;
  readonly runtimeSummary: ReturnType<typeof remoteAgentRuntimeSummary>;
  readonly status: "staged";
  /** Where verified bytes came from: uploaded, already managed, or the manual inbox. */
  readonly placement: "upload" | "managed" | "inbox";
  /** A manual inbox candidate exists for this digest but does not match the signed build. */
  readonly inboxConflict: boolean;
  readonly platform: RemoteAgentPlatformInfo;
  readonly targetTriple: RemoteAgentTargetTriple;
  readonly artifact: RemoteAgentArtifact;
  readonly paths: RemoteAgentInstallPaths;
  /** Remote shell path understood by RemoteAgentConnection.ssh. */
  readonly binaryPath: string;
}

export interface RemoteAgentResolvedArtifact {
  readonly platform: RemoteAgentPlatformInfo;
  readonly targetTriple: RemoteAgentTargetTriple;
  readonly artifact: RemoteAgentArtifact;
}
