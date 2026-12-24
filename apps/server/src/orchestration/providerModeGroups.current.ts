import type { ProviderKind } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { deriveProviderModes, validateProviderModeSelection } from "@bigbud/shared/providerModes";
import { Effect, Option } from "effect";
import { qualifiedModeGroups } from "../provider/providerModeDiscovery.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";

export const currentModeGroups = Effect.fn("currentModeGroups")(function* (provider: ProviderKind) {
  if (provider !== "cursor" && provider !== "devin") return qualifiedModeGroups(provider);
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  if (Option.isNone(registry)) return [];
  return (
    (yield* registry.value.getProviders).find((row) => row.provider === provider)?.modeGroups ?? []
  );
});

// Never let a missing native id select the group's (potentially more permissive) default.
export function checkedProviderModes(
  groups: readonly ServerProviderModeGroup[],
  selection: ProviderModeSelection,
) {
  if (!groups.length || validateProviderModeSelection(groups, selection).length) return undefined;
  return deriveProviderModes(groups, selection);
}

export const restrictedModes = {
  runtimeMode: "approval-required",
  interactionMode: "default",
} as const;
