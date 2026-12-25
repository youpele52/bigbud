/**
 * Seed mode groups each provider publishes before (or without) live discovery.
 *
 * A seed describes exactly what the adapter does with the legacy enums today, so
 * publishing it changes no behaviour: the Permissions list only offers levels the adapter
 * genuinely distinguishes, and the Mode list only appears where Plan really works.
 * `providerModeGroups.test.ts` pins each seed against the adapter behaviour.
 *
 * @module providerModeGroups
 */
import {
  DEFAULT_RUNTIME_MODE,
  PROVIDER_INTERACTION_MODES,
  RUNTIME_MODES,
  type ProviderKind,
  type RuntimeMode,
} from "@bigbud/contracts";
import type {
  ServerProviderModeGroup,
  ServerProviderModeOption,
} from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeKey, RUNTIME_MODE_RANK } from "@bigbud/shared/providerModes";

import { ohMyPiModeGroup, ohMyPiPermissionsGroup } from "./Layers/OhMyPi/Provider.modes.ts";
import { cursorModeGroup } from "./Layers/Cursor/Provider.modes.ts";
import { devinModeGroup } from "./Layers/Devin/Provider.modes.ts";
import { antigravityModeGroup } from "./Layers/Antigravity/Provider.modes.ts";
import { acpPromptAccessGroup } from "./acp/acpNativeModeGroup.ts";
import { claudeModeGroup } from "./Layers/Claude/Provider.modes.ts";
import { copilotModeGroup } from "./Layers/Copilot/Provider.modes.ts";
import { codexModeGroup, codexPermissionsGroup } from "./Layers/Codex/Provider.modes.ts";
import { musePermissionsGroup } from "./Layers/Muse/Provider.modes.ts";
import { MUSE_SUPPORTED_RUNTIME_MODES } from "./Layers/Muse/Provider.permissions.ts";

export const BIGBUD_ACCESS_GROUP_ID = "access";
export const BIGBUD_MODE_GROUP_ID = "mode";

export const ACCESS_LABELS: Readonly<Record<RuntimeMode, string>> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  "full-access": "Full access",
};

/** How a provider treats the legacy plan value today. */
type PlanSupport = "native" | "ignored" | "rejected";

interface ProviderModeSeed {
  /** Access levels the adapter genuinely distinguishes. */
  readonly accessLevels: ReadonlyArray<RuntimeMode>;
  readonly plan: PlanSupport;
  /** The provider's own Mode list; absent uses bigbud's Chat / Plan list when plan is native. */
  readonly modeGroup?: () => ServerProviderModeGroup;
  /** The provider's own access-carrying list; absent uses bigbud's Permissions list. */
  readonly accessGroup?: () => ServerProviderModeGroup;
}

const ALL_LEVELS = RUNTIME_MODES;

export const PROVIDER_MODE_SEEDS: { readonly [Provider in ProviderKind]: ProviderModeSeed } = {
  antigravity: { accessLevels: ALL_LEVELS, plan: "native", modeGroup: antigravityModeGroup },
  claudeAgent: { accessLevels: ALL_LEVELS, plan: "native", modeGroup: claudeModeGroup },
  cliProxy: { accessLevels: ALL_LEVELS, plan: "native", modeGroup: claudeModeGroup },
  codex: {
    accessLevels: ALL_LEVELS,
    plan: "native",
    modeGroup: codexModeGroup,
    accessGroup: codexPermissionsGroup,
  },
  // Auto-accept edits and Supervised both prompt; only Full access auto-approves.
  copilot: {
    accessLevels: ["approval-required", "full-access"],
    plan: "native",
    modeGroup: copilotModeGroup,
  },
  cursor: {
    accessLevels: ALL_LEVELS,
    plan: "native",
    modeGroup: cursorModeGroup,
    accessGroup: acpPromptAccessGroup,
  },
  devin: {
    accessLevels: ALL_LEVELS,
    plan: "native",
    modeGroup: devinModeGroup,
    accessGroup: acpPromptAccessGroup,
  },
  muse: {
    accessLevels: MUSE_SUPPORTED_RUNTIME_MODES,
    plan: "rejected",
    accessGroup: musePermissionsGroup,
  },
  ohMyPi: {
    accessLevels: ALL_LEVELS,
    plan: "native",
    modeGroup: ohMyPiModeGroup,
    accessGroup: ohMyPiPermissionsGroup,
  },
  opencode: { accessLevels: ALL_LEVELS, plan: "rejected" },
  opencodeV2: { accessLevels: ALL_LEVELS, plan: "rejected" },
  // Only Full access auto-answers confirm prompts.
  pi: { accessLevels: ["approval-required", "full-access"], plan: "ignored" },
};

/** The listed level an unlisted legacy level runs as: never more permissive. */
function listedLevelFor(
  levels: ReadonlyArray<RuntimeMode>,
  requested: RuntimeMode,
): RuntimeMode | undefined {
  const notHigher = levels.filter(
    (level) => RUNTIME_MODE_RANK[level] <= RUNTIME_MODE_RANK[requested],
  );
  return notHigher.toSorted((a, b) => RUNTIME_MODE_RANK[b] - RUNTIME_MODE_RANK[a])[0];
}

/** bigbud's own Permissions list, offered to providers without native permission levels. */
export function bigbudAccessGroup(input: {
  readonly levels: ReadonlyArray<RuntimeMode>;
  readonly plan: PlanSupport;
}): ServerProviderModeGroup {
  const options: Array<ServerProviderModeOption> = [];
  for (const level of RUNTIME_MODES) {
    if (!input.levels.includes(level)) continue;
    const option: { -readonly [K in keyof ServerProviderModeOption]: ServerProviderModeOption[K] } =
      { id: level, label: ACCESS_LABELS[level], grantsAccess: level, requiresAccess: level };
    if (level === DEFAULT_RUNTIME_MODE) option.isDefault = true;
    options.push(option);
  }
  const legacySelection: Record<string, string> = {};
  for (const runtimeMode of RUNTIME_MODES) {
    const listed = listedLevelFor(input.levels, runtimeMode);
    if (listed === undefined) continue;
    for (const interactionMode of PROVIDER_INTERACTION_MODES) {
      if (interactionMode === "plan" && input.plan === "rejected") continue;
      legacySelection[legacyModeKey(runtimeMode, interactionMode)] = listed;
    }
  }
  return {
    id: BIGBUD_ACCESS_GROUP_ID,
    label: "Permissions",
    origin: "bigbud",
    source: "seed",
    apply: "restart-session",
    carriesAccess: true,
    options,
    legacySelection,
  };
}

/** Seed groups in menu order: the Mode list first, then access-carrying lists. */
export function seedProviderModeGroups(
  provider: ProviderKind,
): ReadonlyArray<ServerProviderModeGroup> {
  const seed = PROVIDER_MODE_SEEDS[provider];
  const access =
    seed.accessGroup?.() ?? bigbudAccessGroup({ levels: seed.accessLevels, plan: seed.plan });
  const mode = seed.modeGroup?.();
  // A native list that carries access replaces bigbud's Permissions list (decision 3).
  if (mode?.carriesAccess && !seed.accessGroup) return [mode];
  return mode ? [mode, access] : [access];
}
