import type { TerminalAgentHookRelayStatus } from "@bigbud/contracts/workspace/terminal.agentHooks.ts";

/** What each Direct SSH hook relay outcome means for the user's new panes on that host. */
export const RELAY_STATE_TEXT: Record<TerminalAgentHookRelayStatus["state"], string> = {
  active: "The observation relay is running on this host.",
  idle: "No active relay. Open a new terminal on this host to start observing it.",
  "not-installed":
    "Hooks are off: this host has no bigbud remote agent. Install it in Remote agents above; terminals still open normally.",
  "update-required":
    "Hooks are off: this host's bigbud remote agent is too old. Update it in Remote agents above.",
  unavailable: "Hooks are off: the hook relay could not start on this host. Terminals still open.",
  lost: "The hook relay stopped. Status in open terminals shows as unknown; a new terminal starts it again.",
};

/** Green when working; amber for every non-fatal reason hooks are off. */
export function relayStateTone(
  state: TerminalAgentHookRelayStatus["state"],
): "success" | "warning" {
  return state === "active" ? "success" : "warning";
}
