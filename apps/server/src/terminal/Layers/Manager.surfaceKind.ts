import { isWslTerminalTargetId } from "@bigbud/shared/terminalExecutionTarget";
import { isRemoteAgentExecutionTarget } from "../../remote-agent/remoteAgentTransport.ts";
import { parseSshExecutionTarget } from "../../ssh/sshExecutionTarget.ts";

export type TerminalSurfaceKind = "local" | "wsl" | "direct-ssh" | "remote-agent";

/** Where a pane's shell runs, from its execution target id. */
export function terminalSurfaceKind(targetId: string): TerminalSurfaceKind {
  if (isRemoteAgentExecutionTarget(targetId)) return "remote-agent";
  if (parseSshExecutionTarget(targetId) !== null) return "direct-ssh";
  if (isWslTerminalTargetId(targetId)) return "wsl";
  return "local";
}
