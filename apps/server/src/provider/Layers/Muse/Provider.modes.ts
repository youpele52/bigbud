/**
 * Muse's native Permissions list (`permissionProfile/list`).
 *
 * Phase 0 (Muse 1.5.1) lists `:read-only`, `:ask-me`, `:auto-review` and `:unrestricted`,
 * all natively available. bigbud has qualified only `:ask-me` (with approval mode
 * `promptUnmatched`, see `Provider.permissions.ts`), so the other profiles are published
 * as unavailable until each is qualified. The legacy mapping is today's: Auto-accept edits
 * runs `:ask-me`, an inherited Full access is downgraded to it, Supervised and plan are
 * rejected.
 *
 * @module Muse/Provider.modes
 */
import type { RuntimeMode } from "@bigbud/contracts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";

import { nativeAccessGroup } from "../../providerModeGroups.nativeAccess.ts";
import {
  MUSE_UNSUPPORTED_MODE_REASON,
  resolveMusePermissionSelection,
  type MuseModeResolution,
} from "./Provider.permissions.ts";

export const MUSE_PERMISSIONS_GROUP_ID = "permissions";
export const MUSE_QUALIFIED_PROFILE = ":ask-me";

const NOT_QUALIFIED =
  "Not yet qualified with bigbud. Muse Code runs only the Ask me profile from bigbud for now.";

export function musePermissionsGroup(): ServerProviderModeGroup {
  return nativeAccessGroup({
    id: MUSE_PERMISSIONS_GROUP_ID,
    source: "seed",
    apply: "restart-session",
    defaultId: MUSE_QUALIFIED_PROFILE,
    planSupported: false,
    legacyProfiles: {
      "auto-accept-edits": MUSE_QUALIFIED_PROFILE,
      // `downgradeMuseInheritedRuntimeMode`: inherited Full access runs as Ask me.
      "full-access": MUSE_QUALIFIED_PROFILE,
    },
    choices: [
      {
        id: ":read-only",
        label: "Read only",
        description: "Reads files only.",
        grantsAccess: "approval-required",
        available: false,
        unavailableReason: NOT_QUALIFIED,
      },
      {
        id: MUSE_QUALIFIED_PROFILE,
        label: "Ask me",
        description:
          "Edits workspace and temporary files; asks before protected writes, new network targets and other restricted actions.",
        grantsAccess: "auto-accept-edits",
      },
      {
        id: ":auto-review",
        label: "Auto-review",
        description: "Same access as Ask me; an AI reviewer decides eligible approval requests.",
        grantsAccess: "auto-accept-edits",
        // Approvals are decided without the user, so a delegated child needs Full access.
        requiresAccess: "full-access",
        available: false,
        unavailableReason: NOT_QUALIFIED,
      },
      {
        id: ":unrestricted",
        label: "Unrestricted",
        description: "No filesystem sandbox or approval prompts.",
        grantsAccess: "full-access",
        available: false,
        unavailableReason: NOT_QUALIFIED,
      },
    ],
  });
}

/**
 * The native permissions a Muse session starts with. A selected profile is honoured only
 * when it is the qualified profile and agrees with the legacy level the session runs; any
 * other selected profile is refused rather than reinterpreted. Without a selection the
 * legacy level decides, exactly as before.
 */
export function resolveMuseSessionPermissions(input: {
  readonly selectedProfile: string | undefined;
  readonly runtimeMode: RuntimeMode;
}): MuseModeResolution {
  const legacy = resolveMusePermissionSelection(input.runtimeMode);
  if (input.selectedProfile === undefined) return legacy;
  if (
    input.selectedProfile === MUSE_QUALIFIED_PROFILE &&
    legacy.supported &&
    legacy.selection.permissionProfile === MUSE_QUALIFIED_PROFILE
  ) {
    return legacy;
  }
  return {
    supported: false,
    reason:
      input.selectedProfile === MUSE_QUALIFIED_PROFILE
        ? MUSE_UNSUPPORTED_MODE_REASON
        : `Muse permission profile '${input.selectedProfile}' is not qualified with bigbud. ${MUSE_UNSUPPORTED_MODE_REASON}`,
  };
}
