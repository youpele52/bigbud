import type { RemoteAgentHello } from "../remote-agent/remoteAgentProtocol.ts";
import { remoteAgentTerminalWorkspaceHandle } from "../remote-agent/remoteAgentPtyClient.lifecycle.ts";

const required = [
  "terminal.workspace-bind",
  "terminal.pty",
  "terminal.pty-inventory",
  "terminal.pty-detach",
  "terminal.screen",
  "terminal.pty-input-reconcile",
];
const supported = new Set([...required, "terminal.shell-profiles", "terminal.query-responder"]);

export function verifyTerminalHelper(
  hello: Pick<RemoteAgentHello, "agentEpoch" | "capabilities">,
  expectedEpoch?: string,
) {
  const { agentEpoch, capabilities } = hello;
  if (!agentEpoch.trim() || (expectedEpoch !== undefined && expectedEpoch !== agentEpoch))
    throw new Error("Invalid terminal helper epoch.");
  const names = new Set(capabilities.map((c) => c.name));
  if (
    names.size !== capabilities.length ||
    capabilities.some((c) => c.major !== 1 || !supported.has(c.name)) ||
    required.some((name) => !names.has(name))
  )
    throw new Error("Invalid terminal helper capabilities.");
  return agentEpoch;
}

export function terminalHelperHandle(root: string) {
  return remoteAgentTerminalWorkspaceHandle("terminal-helper-v1", root);
}
