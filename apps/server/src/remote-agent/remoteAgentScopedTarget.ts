import {
  isRemoteAgentTargetTriple,
  remoteAgentTargetArchitecture,
} from "@bigbud/shared/remoteAgentArtifact";
import type { RemoteAgentHello } from "./remoteAgentProtocol.ts";

// A scoped-only stdio endpoint is not a supervisor runtime or an installable artifact.
export const scopedDarwinTarget = "aarch64-apple-darwin";

export function matchesScopedWorkspacePlatform(
  target: string,
  hello: Pick<RemoteAgentHello, "os" | "architecture">,
) {
  if (target === scopedDarwinTarget)
    return hello.os === "macos" && hello.architecture === "aarch64";
  return (
    isRemoteAgentTargetTriple(target) &&
    hello.os === "linux" &&
    hello.architecture === remoteAgentTargetArchitecture(target)
  );
}
