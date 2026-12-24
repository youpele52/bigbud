import { CommandId, type ThreadId, type ModelSelection } from "@bigbud/contracts";
import type { ServerConfig } from "@bigbud/contracts/server/server";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  deriveProviderModes,
  newThreadProviderModes,
  validateProviderModeSelection,
} from "@bigbud/shared/providerModes";
import type { MobileDraftThread } from "../lib/mobileDraftThread";

export function mobileDraftModes(
  draft: MobileDraftThread,
  provider: ModelSelection["provider"],
  config?: ServerConfig | null,
) {
  const sameProvider = draft.modelSelection?.provider === provider;
  const saved =
    draft.modeSelections?.[provider] ?? (sameProvider ? draft.providerModeSelection : undefined);
  const groups = config?.providers.find((entry) => entry.provider === provider)?.modeGroups;
  if (saved) {
    // A vanished mode cannot silently inherit a more permissive default.
    if (!groups?.length || validateProviderModeSelection(groups, saved).length) return null;
    return { ...deriveProviderModes(groups, saved), providerModeSelection: saved };
  }
  if (sameProvider) return draft;
  return config
    ? newThreadProviderModes(provider, config)
    : {
        runtimeMode: draft.runtimeMode,
        interactionMode: draft.interactionMode,
        providerModeSelection: undefined,
      };
}

export function saveMobileMode(
  draft: MobileDraftThread,
  provider: ModelSelection["provider"],
  selection: ProviderModeSelection,
) {
  return { ...draft, modeSelections: { ...draft.modeSelections, [provider]: selection } };
}

export function mobileModeCommand(threadId: ThreadId, selection: ProviderModeSelection) {
  return {
    type: "thread.provider-modes.set",
    commandId: CommandId.make(crypto.randomUUID()),
    threadId,
    selection,
    createdAt: new Date().toISOString(),
  } as const;
}
