import type {
  TerminalAgentHookRelayStatus,
  TerminalAgentHookRelayStatuses,
} from "@bigbud/contracts/workspace/terminal.agentHooks.ts";
import { relayHostIdentity } from "./sshOwnerProductionTerminalHooks.policy.ts";

const MAX_HOSTS = 64;
const states = new Map<string, TerminalAgentHookRelayStatus>();

export function recordTerminalHookRelayState(
  targetId: string,
  state: TerminalAgentHookRelayStatus["state"],
  atMs = Date.now(),
): void {
  const host = relayHostIdentity(targetId);
  if (!host) return;
  states.delete(host.key);
  states.set(host.key, { targetId: host.key, hostLabel: host.hostLabel, state, atMs });
  if (states.size > MAX_HOSTS) states.delete(states.keys().next().value!);
}

export function terminalHookRelayStates(
  configuredTargets?: ReadonlyArray<string>,
): TerminalAgentHookRelayStatuses {
  const result = new Map<string, TerminalAgentHookRelayStatus>();
  if (configuredTargets) {
    for (const target of configuredTargets) {
      const host = relayHostIdentity(target);
      if (host)
        result.set(
          host.key,
          states.get(host.key) ?? {
            targetId: host.key,
            hostLabel: host.hostLabel,
            state: "idle",
            atMs: 0,
          },
        );
    }
  } else {
    for (const row of states.values()) if (row.state !== "idle") result.set(row.targetId, row);
  }
  return [...result.values()].toSorted((a, b) => a.hostLabel.localeCompare(b.hostLabel));
}

export function resetTerminalHookRelayStates(): void {
  states.clear();
}
