import { isRetiredProvider } from "@bigbud/shared/providerLifecycle";
import { providerModeSelectionsEqual } from "@bigbud/shared/providerModes";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  type ModelSelection,
  type HistoricalModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@bigbud/contracts";

import { readNativeApi } from "../../../../rpc/nativeApi";
import { modelSelectionsEqual } from "../ChatView.modelSelection.logic";
import { newCommandId } from "~/lib/utils";
import { dispatchCommandWithOutcomeRecovery } from "~/lib/orchestrationCommandRecovery";
import { useComposerDraftStore } from "~/stores/composer/composer.store";
import {
  readValidProviderModeDraft,
  useProviderModeDraftStore,
} from "~/stores/composer/providerModeDraft.store";

export async function persistThreadSettingsForNextTurn(input: {
  threadId: ThreadId;
  createdAt: string;
  modelSelection?: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  serverThread:
    | {
        modelSelection: HistoricalModelSelection;
        runtimeMode: RuntimeMode;
        interactionMode: ProviderInteractionMode;
        providerModeSelection?: ProviderModeSelection | null;
      }
    | null
    | undefined;
}) {
  if (!input.serverThread || isRetiredProvider(input.serverThread.modelSelection.provider)) {
    return;
  }
  const api = readNativeApi();
  if (!api) {
    return;
  }

  if (
    input.modelSelection !== undefined &&
    !modelSelectionsEqual(input.modelSelection, input.serverThread.modelSelection)
  ) {
    await dispatchCommandWithOutcomeRecovery(api, {
      type: "thread.meta.update",
      commandId: newCommandId(),
      threadId: input.threadId,
      modelSelection: input.modelSelection,
    });
  }

  // A native selection the legacy values cannot express replaces both legacy commands.
  const modeDraft = readValidProviderModeDraft(input.threadId, {
    provider: input.modelSelection?.provider ?? input.serverThread.modelSelection.provider,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
  });
  if (modeDraft) {
    if (
      !providerModeSelectionsEqual(modeDraft.selection, input.serverThread.providerModeSelection)
    ) {
      await dispatchCommandWithOutcomeRecovery(api, {
        type: "thread.provider-modes.set",
        commandId: newCommandId(),
        threadId: input.threadId,
        selection: modeDraft.selection,
        createdAt: input.createdAt,
      });
    }
    useProviderModeDraftStore.getState().setDraft(input.threadId, null);
    clearPinnedAccess(input.threadId);
    return;
  }

  if (input.runtimeMode !== input.serverThread.runtimeMode) {
    await dispatchCommandWithOutcomeRecovery(api, {
      type: "thread.runtime-mode.set",
      commandId: newCommandId(),
      threadId: input.threadId,
      runtimeMode: input.runtimeMode,
      createdAt: input.createdAt,
    });
  }

  if (input.interactionMode !== input.serverThread.interactionMode) {
    await dispatchCommandWithOutcomeRecovery(api, {
      type: "thread.interaction-mode.set",
      commandId: newCommandId(),
      threadId: input.threadId,
      interactionMode: input.interactionMode,
      createdAt: input.createdAt,
    });
  }
  clearPinnedAccess(input.threadId);
}

/**
 * Once the thread holds the composer's access, the composer follows the server again: a
 * level left pinned would later send a stale level back, e.g. after a parent sync re-linked
 * a child (child-access-follows-parent plan).
 */
function clearPinnedAccess(threadId: ThreadId) {
  useComposerDraftStore.getState().setRuntimeMode(threadId, null);
}
