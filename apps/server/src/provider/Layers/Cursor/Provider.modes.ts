/**
 * Cursor Agent's native ACP session modes.
 *
 * Verified in Phase 0 (`cursor-agent --trust acp`): `agent` (current on a new session),
 * `plan` and `ask`; both `session/set_config_option("mode")` and `session/set_mode` switch
 * them. The legacy mapping is the adapter's alias mapping: Supervised selects `ask`,
 * Auto-accept edits and Full access select `agent`, Plan selects `plan`.
 *
 * Grok Build 2.x (`grok agent stdio`) names its implement mode `default` (label "Agent")
 * instead of `agent`; the shared alias list already maps it, and it needs the same access.
 *
 * @module Cursor/Provider.modes
 */
import type { RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import type { AcpSessionModeState } from "../../acp/AcpRuntimeModel.ts";
import { acpNativeModeGroup } from "../../acp/acpNativeModeGroup.ts";

export const CURSOR_SEED_MODE_STATE: AcpSessionModeState = {
  currentModeId: "agent",
  availableModes: [
    { id: "agent", name: "Agent", description: "Full agent capabilities with tool access" },
    {
      id: "plan",
      name: "Plan",
      description: "Read-only mode for planning and designing before implementation",
    },
    { id: "ask", name: "Ask", description: "Q&A mode - no edits or command execution" },
  ],
};

/** Legacy Supervised never runs `agent`, so a ceiling must allow Auto-accept edits for it. */
export const CURSOR_MODE_REQUIRES_ACCESS: Readonly<Record<string, RuntimeMode>> = {
  agent: "auto-accept-edits",
  default: "auto-accept-edits",
  plan: "approval-required",
  ask: "approval-required",
};

/** The seed list, or the list a live session advertised. */
export function cursorModeGroup(live?: AcpSessionModeState): ServerProviderModeGroup {
  return acpNativeModeGroup({
    source: live ? "live" : "seed",
    modeState: live ?? CURSOR_SEED_MODE_STATE,
    requiresAccess: CURSOR_MODE_REQUIRES_ACCESS,
  });
}
