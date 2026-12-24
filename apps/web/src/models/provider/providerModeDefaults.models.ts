import type { ProviderKind, ThreadId } from "@bigbud/contracts";
import { newThreadProviderModes } from "@bigbud/shared/providerModes";
import { useProviderModeDraftStore } from "../../stores/composer/providerModeDraft.store";
import { getServerConfig } from "../../rpc/serverState";

/** Snapshot defaults once for this draft. A later settings change only affects new drafts. */
export function resolveNewThreadModes(
  provider: ProviderKind | null | undefined,
  threadId: ThreadId,
) {
  const config = getServerConfig();
  if (!config) return null;
  const { providerModeSelection, ...modes } = newThreadProviderModes(provider, config);
  if (provider && providerModeSelection) {
    useProviderModeDraftStore
      .getState()
      .setDraft(threadId, { provider, selection: providerModeSelection, ...modes });
  }
  return modes;
}
