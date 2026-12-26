/**
 * Builds the native Mode group of an ACP agent whose adapter maps bigbud's legacy values
 * onto its modes by alias (Cursor, Devin).
 *
 * The published `legacySelection` is computed with the adapter's own alias mapping
 * (`resolveLegacyAcpModeId`) over the same mode list, so a thread without a native
 * selection lands on exactly the mode the adapter selects for it. The group carries no
 * access: bigbud's Permissions group still decides how permission prompts are answered.
 *
 * @module acpNativeModeGroup
 */
import { PROVIDER_INTERACTION_MODES, RUNTIME_MODES, type RuntimeMode } from "@bigbud/contracts";
import type {
  ServerProviderModeGroup,
  ServerProviderModeOption,
  ServerProviderModeSource,
} from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeKey } from "@bigbud/shared/providerModes";

import type { AcpSessionMode, AcpSessionModeState } from "./AcpRuntimeModel.ts";
import { resolveLegacyAcpModeId } from "./acpNativeModes.ts";
import { isPlanMode } from "./acpSessionModes.ts";

/** Unclassified native modes are treated as the most permissive for ceilings. */
const UNCLASSIFIED_REQUIRES_ACCESS: RuntimeMode = "full-access";

export function acpNativeModeGroup(input: {
  readonly source: ServerProviderModeSource;
  readonly modeState: AcpSessionModeState;
  /** The bigbud level a caller must hold to choose each mode, keyed by native id. */
  readonly requiresAccess: Readonly<Record<string, RuntimeMode>>;
}): ServerProviderModeGroup {
  const { modeState } = input;
  const options = modeState.availableModes.map(
    (mode: AcpSessionMode): ServerProviderModeOption => ({
      id: mode.id,
      label: mode.name,
      ...(mode.description ? { description: mode.description } : {}),
      ...(mode.id === modeState.currentModeId ? { isDefault: true } : {}),
      grantsAccess:
        mode.id !== "ask" && Object.hasOwn(input.requiresAccess, mode.id)
          ? "full-access"
          : "approval-required",
      requiresAccess: Object.hasOwn(input.requiresAccess, mode.id)
        ? input.requiresAccess[mode.id]!
        : UNCLASSIFIED_REQUIRES_ACCESS,
      ...(isPlanMode(mode) ? { interaction: "plan" as const } : {}),
    }),
  );
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES) {
    for (const interactionMode of PROVIDER_INTERACTION_MODES) {
      // Without a plan mode the adapter leaves the session in its current (default-level) mode.
      const modeId =
        resolveLegacyAcpModeId({ interactionMode, runtimeMode, modeState }) ??
        resolveLegacyAcpModeId({ interactionMode: "default", runtimeMode, modeState });
      if (modeId !== undefined)
        legacySelection[legacyModeKey(runtimeMode, interactionMode)] = modeId;
    }
  }
  return {
    id: "mode",
    label: "Mode",
    origin: "native",
    source: input.source,
    apply: "in-session",
    carriesAccess: true,
    options,
    legacySelection,
  };
}

/** Prompt decisions are a separate axis: ask + full still keeps bigbud supervised. */
export function acpPromptAccessGroup(): ServerProviderModeGroup {
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES)
    for (const interaction of PROVIDER_INTERACTION_MODES)
      legacySelection[legacyModeKey(runtimeMode, interaction)] =
        runtimeMode === "full-access" ? "full-access" : "ask";
  return {
    id: "access",
    label: "Permissions",
    origin: "bigbud",
    source: "seed",
    apply: "in-session",
    carriesAccess: true,
    legacySelection,
    options: [
      {
        id: "ask",
        label: "Ask before actions",
        grantsAccess: "auto-accept-edits",
        requiresAccess: "approval-required",
      },
      {
        id: "full-access",
        label: "Full access",
        grantsAccess: "full-access",
        requiresAccess: "full-access",
        isDefault: true,
      },
    ],
  };
}
