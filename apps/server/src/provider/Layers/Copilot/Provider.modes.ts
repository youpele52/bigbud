/**
 * GitHub Copilot's native session modes (`session.rpc.mode.get/set`).
 *
 * Verified in Phase 0 against Copilot CLI 1.0.69 / SDK 1.0.28, and re-checked against the SDK 2.0.16
 * generated `rpc.d.ts` and `session-events.d.ts` (`SessionMode`, `ModeSetResult`): exactly `interactive`,
 * `plan` and `autopilot`; `mode.set` reports `modeApplied: true` and emits
 * `session.mode_changed`. Permissions stay bigbud's own list because Copilot permission
 * prompts are answered by bigbud.
 *
 * @module Copilot/Provider.modes
 */
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import { nativeModeGroup } from "../../providerModeGroups.native.ts";

export const COPILOT_SESSION_MODES = ["interactive", "plan", "autopilot"] as const;
export type CopilotSessionMode = (typeof COPILOT_SESSION_MODES)[number];

export function copilotModeGroup(): ServerProviderModeGroup {
  return nativeModeGroup({
    source: "seed",
    apply: "next-turn",
    defaultId: "interactive",
    planId: "plan",
    choices: [
      { id: "interactive", label: "Interactive", description: "Works with you turn by turn" },
      {
        id: "plan",
        label: "Plan",
        description: "Plans before it changes anything",
        interaction: "plan",
      },
      {
        id: "autopilot",
        label: "Autopilot",
        description: "Keeps working without waiting for you",
        // It acts without pausing for the user, so a delegated child needs Full access.
        requiresAccess: "full-access",
      },
    ],
  });
}

/** The Copilot mode a turn runs in: the native selection, else the legacy plan value. */
export function copilotModeForTurn(input: {
  readonly selectedOption: string | undefined;
  readonly interactionMode: "default" | "plan" | undefined;
}): CopilotSessionMode {
  const selected = COPILOT_SESSION_MODES.find((mode) => mode === input.selectedOption);
  if (selected) return selected;
  return input.interactionMode === "plan" ? "plan" : "interactive";
}
