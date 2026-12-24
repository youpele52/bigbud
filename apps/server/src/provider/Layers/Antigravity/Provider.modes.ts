/**
 * Antigravity's native ACP session modes.
 *
 * Verified in Phase 0 (`agy acp` 1.6.1): `default` (current on a new session),
 * `accept-edits`, `auto` and `plan`; both `session/set_config_option("mode")` and
 * `session/set_mode` switch them. The legacy values only ever select `default` or `plan`
 * (D4): permission prompts are answered by bigbud's `acpPermissionPolicy` from the derived
 * access level, whatever mode is selected. `accept-edits` and `auto` approve actions inside
 * agy without asking bigbud, so choosing them needs Full access.
 *
 * @module Antigravity/Provider.modes
 */
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import { nativeModeGroup, type NativeModeChoice } from "../../providerModeGroups.native.ts";

export const ANTIGRAVITY_DEFAULT_MODE_ID = "default";
export const ANTIGRAVITY_PLAN_MODE_ID = "plan";

const ANTIGRAVITY_MODE_CHOICES: ReadonlyArray<NativeModeChoice> = [
  {
    id: ANTIGRAVITY_DEFAULT_MODE_ID,
    label: "Default",
    description: "Ask before edits and commands, per your permission settings.",
  },
  {
    id: "accept-edits",
    label: "Accept edits",
    description: "Approve file edits in the workspace without asking.",
    requiresAccess: "full-access",
  },
  {
    id: "auto",
    label: "Auto",
    description: "Approve edits and safe commands; ask before irreversible actions.",
    requiresAccess: "full-access",
  },
  {
    id: ANTIGRAVITY_PLAN_MODE_ID,
    label: "Plan",
    description: "Plan carefully before executing a task.",
    interaction: "plan",
  },
];

/** Native mode ids a selection may name; anything else (e.g. `yolo`) is never sent. */
export const ANTIGRAVITY_SELECTABLE_MODE_IDS: ReadonlySet<string> = new Set(
  ANTIGRAVITY_MODE_CHOICES.map((choice) => choice.id),
);

export function antigravityModeGroup(): ServerProviderModeGroup {
  return nativeModeGroup({
    source: "seed",
    // Switched with `session/set_config_option("mode")` right before the next prompt.
    apply: "next-turn",
    defaultId: ANTIGRAVITY_DEFAULT_MODE_ID,
    planId: ANTIGRAVITY_PLAN_MODE_ID,
    choices: ANTIGRAVITY_MODE_CHOICES,
  });
}
