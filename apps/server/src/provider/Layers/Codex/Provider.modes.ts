/**
 * Codex's native Mode (collaboration modes) and Permissions (permission profiles) lists.
 *
 * Verified in Phase 0 against codex-cli 0.164.0, 0.166.0 and 0.177.4 (identical responses):
 * `collaborationMode/list` returns `plan` and `default`; `permissionProfile/list` returns the
 * built-in profiles `:read-only`, `:workspace` and `:danger-full-access`, all allowed. The
 * lists are seeded statically because they do not vary across the qualified versions.
 *
 * Each built-in profile is the sandbox bigbud already sends for one access level
 * (`mapCodexRuntimeMode` / `mapCodexTurnSandboxPolicy`), together with that level's approval
 * policy. A selected profile reaches the adapter as the access level it derives (the group
 * carries access, and a change restarts the session), so the adapter keeps sending it through
 * the live-verified `sandbox` / `sandboxPolicy` + `approvalPolicy` fields. The native
 * `permissions` field cannot be combined with those, and selecting a profile through it is
 * not live-verified; `Provider.modes.test.ts` pins each profile to the sandbox bigbud sends.
 *
 * @module Codex/Provider.modes
 */
import type { ProviderInteractionMode, RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import { nativeModeGroup } from "../../providerModeGroups.native.ts";
import { nativeAccessGroup } from "../../providerModeGroups.nativeAccess.ts";

export const CODEX_COLLABORATION_MODES = ["default", "plan"] as const;
export type CodexCollaborationModeId = (typeof CODEX_COLLABORATION_MODES)[number];

/** Built-in Codex permission profiles and the bigbud level whose sandbox each one is. */
export const CODEX_PERMISSION_PROFILES = {
  ":read-only": "approval-required",
  ":workspace": "auto-accept-edits",
  ":danger-full-access": "full-access",
} as const satisfies Readonly<Record<string, RuntimeMode>>;
export type CodexPermissionProfileId = keyof typeof CODEX_PERMISSION_PROFILES;

export const CODEX_PERMISSIONS_GROUP_ID = "permissions";

export function codexModeGroup(): ServerProviderModeGroup {
  return nativeModeGroup({
    source: "seed",
    // Sent with every `turn/start`, so a change rides the next turn.
    apply: "next-turn",
    defaultId: "default",
    planId: "plan",
    choices: [
      { id: "default", label: "Default", description: "Works on your request directly" },
      {
        id: "plan",
        label: "Plan",
        description: "Plans with you before it changes anything",
        interaction: "plan",
      },
    ],
  });
}

export function codexPermissionsGroup(): ServerProviderModeGroup {
  return nativeAccessGroup({
    id: CODEX_PERMISSIONS_GROUP_ID,
    source: "seed",
    // The level is fixed on the live session, so a change restarts it (as Access does today).
    apply: "next-turn",
    defaultId: ":danger-full-access",
    planSupported: true,
    legacyProfiles: {
      "approval-required": ":read-only",
      "auto-accept-edits": ":workspace",
      "full-access": ":danger-full-access",
    },
    choices: [
      {
        id: ":read-only",
        label: "Read only",
        description: "Read-only sandbox; asks before running anything not trusted",
        grantsAccess: CODEX_PERMISSION_PROFILES[":read-only"],
      },
      {
        id: ":workspace",
        label: "Workspace",
        description: "Edits the workspace; asks when it needs more access",
        grantsAccess: CODEX_PERMISSION_PROFILES[":workspace"],
      },
      {
        id: ":danger-full-access",
        label: "Full access",
        description: "No sandbox and no approval prompts",
        grantsAccess: CODEX_PERMISSION_PROFILES[":danger-full-access"],
      },
    ],
  });
}

/** The collaboration mode a Codex turn runs: the native selection, else the legacy plan value. */
export function codexInteractionModeForTurn(input: {
  readonly selectedOption: string | undefined;
  readonly interactionMode: ProviderInteractionMode | undefined;
}): ProviderInteractionMode | undefined {
  const selected = CODEX_COLLABORATION_MODES.find((mode) => mode === input.selectedOption);
  return selected ?? input.interactionMode;
}
