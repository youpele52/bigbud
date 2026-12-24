/**
 * Devin's native ACP session modes.
 *
 * Verified in Phase 0 (Devin Agent 3000.17.20, `devin acp`): `accept-edits` ("Code",
 * current on a new session), `smart`, `ask`, `plan` and `bypass`; both
 * `session/set_config_option("mode")` and `session/set_mode` switch them. Descriptions
 * come from the `mode` config option, since `availableModes` carries none. The legacy
 * mapping is the adapter's alias mapping: Supervised selects `ask`, Auto-accept edits and
 * Full access select `accept-edits` (named "Code"), Plan selects `plan`.
 *
 * @module Devin/Provider.modes
 */
import type { RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import type { AcpSessionModeState } from "../../acp/AcpRuntimeModel.ts";
import { acpNativeModeGroup } from "../../acp/acpNativeModeGroup.ts";

export const DEVIN_SEED_MODE_STATE: AcpSessionModeState = {
  currentModeId: "accept-edits",
  availableModes: [
    { id: "accept-edits", name: "Code", description: "Write and edit code" },
    { id: "smart", name: "Smart", description: "Auto-approve actions the model judges safe" },
    { id: "ask", name: "Ask", description: "Answer questions without code changes" },
    { id: "plan", name: "Plan", description: "Plan changes before implementing" },
    {
      id: "bypass",
      name: "Bypass Permissions",
      description:
        "Auto-approve all tool calls unless your organization's policy requires approval",
    },
  ],
};

/**
 * `smart` and `bypass` approve tool calls inside Devin without asking bigbud, so choosing
 * them needs Full access; legacy Supervised never runs `accept-edits`.
 */
export const DEVIN_MODE_REQUIRES_ACCESS: Readonly<Record<string, RuntimeMode>> = {
  "accept-edits": "auto-accept-edits",
  smart: "full-access",
  ask: "approval-required",
  plan: "approval-required",
  bypass: "full-access",
};

/** The seed list, or the list a live session advertised. */
export function devinModeGroup(live?: AcpSessionModeState): ServerProviderModeGroup {
  return acpNativeModeGroup({
    source: live ? "live" : "seed",
    modeState: live ?? DEVIN_SEED_MODE_STATE,
    requiresAccess: DEVIN_MODE_REQUIRES_ACCESS,
  });
}
