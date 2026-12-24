import { useCallback, useEffect, useRef } from "react";
import { deriveProviderModes, validateProviderModeSelection } from "@bigbud/shared/providerModes";
import { mergeLegacyProviderModes } from "@bigbud/shared/providerModes.legacy";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ProviderInteractionMode } from "@bigbud/contracts";
import {
  useProviderModeDraftStore,
  validProviderModeDraft,
} from "~/stores/composer/providerModeDraft.store";
import { readNativeApi } from "~/rpc/nativeApi";
import { newCommandId } from "~/lib/utils";
import { dispatchCommandWithOutcomeRecovery } from "~/lib/orchestrationCommandRecovery";
import { toastManager } from "~/components/ui/toast";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import type { ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import type { ComposerProviderModeDraftChange } from "../../common/CompactComposerControlsMenu.types";
import { displayedModeSelection } from "../../common/ComposerModeGroups.logic";
import {
  modeChangeAltersAccess,
  useModeDraftFollowsServerAccess,
} from "./chat-view-runtime.providerModes.access";

export function useComposerProviderModeSelection(
  base: ChatViewBaseState,
  composer: ChatViewComposerDerivedState,
  focus: () => void,
) {
  const { threadId, serverThread, runtimeMode, interactionMode } = base;
  const latest = serverThread?.activities.at(-1);
  const observed = useRef({ threadId, id: latest?.id, loaded: !!serverThread });
  useEffect(() => {
    const previous = observed.current;
    observed.current = { threadId, id: latest?.id, loaded: !!serverThread };
    if (
      previous.loaded &&
      previous.threadId === threadId &&
      latest?.kind === "provider.mode-change-failed" &&
      latest.id !== previous.id
    )
      toastManager.add({
        type: "warning",
        title: "Mode change not confirmed",
        description: latest.summary,
      });
  }, [threadId, latest, serverThread]);
  const provider = composer.selectedProvider;
  const groups = composer.providerStatuses.find(
    (status) => status.provider === provider,
  )?.modeGroups;
  const draft = useProviderModeDraftStore((state) => state.byThreadId[threadId]?.[provider]);
  const providerModeSelection =
    validProviderModeDraft(draft, { provider, runtimeMode, interactionMode })?.selection ??
    serverThread?.providerModeSelection ??
    null;
  useModeDraftFollowsServerAccess({
    threadId,
    provider,
    groups,
    serverThread,
    accessPinned: base.composerDraft.runtimeMode != null,
  });
  const previous = useRef<{ key: string; selection: ProviderModeSelection } | null>(null);
  const key = `${threadId}:${provider}`;
  const onProviderModeSelectionChange = useCallback(
    (change: ComposerProviderModeDraftChange | null) => {
      if (!change || !groups?.length) return;
      if (change.interactionMode === "plan" && interactionMode !== "plan")
        previous.current = {
          key,
          selection: displayedModeSelection(
            groups,
            providerModeSelection,
            runtimeMode,
            interactionMode,
          ),
        };
      if (
        !serverThread ||
        serverThread.modelSelection.provider !== provider ||
        serverThread.session?.activeTurnId
      ) {
        useProviderModeDraftStore.getState().setDraft(threadId, { provider, ...change });
        const { runtimeMode, interactionMode } = change;
        // Only an access change pins access; a Plan toggle keeps following the server's.
        const pinsAccess =
          !serverThread ||
          serverThread.modelSelection.provider !== provider ||
          modeChangeAltersAccess(groups, serverThread, change);
        base.setComposerDraftRuntimeMode(threadId, pinsAccess ? runtimeMode : null);
        base.setComposerDraftInteractionMode(threadId, interactionMode);
        if (base.isLocalDraftThread)
          base.setDraftThreadContext(threadId, { runtimeMode, interactionMode });
      } else {
        const api = readNativeApi();
        if (!api || serverThread.pendingSelection) return;
        void dispatchCommandWithOutcomeRecovery(api, {
          type: "thread.provider-modes.set",
          threadId,
          selection: change.selection,
          createdAt: new Date().toISOString(),
          commandId: newCommandId(),
        })
          .then(() => {
            useProviderModeDraftStore.getState().setDraft(threadId, null);
            base.setComposerDraftRuntimeMode(threadId, null);
            base.setComposerDraftInteractionMode(threadId, null);
          })
          .catch((error) =>
            toastManager.add({
              type: "warning",
              title: "Mode did not change",
              description:
                error instanceof Error ? error.message : "Refresh the provider and try again.",
            }),
          );
      }
      focus();
    },
    [
      groups,
      threadId,
      provider,
      serverThread,
      base,
      focus,
      interactionMode,
      key,
      providerModeSelection,
      runtimeMode,
    ],
  );
  const selectInteraction = useCallback(
    (next: ProviderInteractionMode) => {
      if (!groups?.length) return false;
      if (
        !groups.some((group) =>
          group.options.some(
            (option) => option.interaction === "plan" && option.available !== false,
          ),
        )
      ) {
        toastManager.add({
          type: "warning",
          title: "Plan mode is not available for this provider.",
        });
        return true;
      }
      const current = displayedModeSelection(
        groups,
        providerModeSelection,
        runtimeMode,
        interactionMode,
      );
      const remembered = previous.current?.key === key ? previous.current.selection : undefined;
      const mapped = mergeLegacyProviderModes(
        groups,
        { runtimeMode, interactionMode, providerModeSelection: current },
        { runtimeMode, interactionMode: next },
      );
      if (!mapped) return true;
      const selection = { ...mapped };
      if (
        next === "default" &&
        remembered &&
        !validateProviderModeSelection(groups, remembered).length
      ) {
        for (const group of groups) {
          const entry = remembered[group.id];
          if (
            entry &&
            !group.carriesAccess &&
            group.options.some((option) => option.interaction === "plan")
          )
            selection[group.id] = entry;
        }
      }
      onProviderModeSelectionChange({ selection, ...deriveProviderModes(groups, selection) });
      return true;
    },
    [
      groups,
      interactionMode,
      key,
      onProviderModeSelectionChange,
      providerModeSelection,
      runtimeMode,
    ],
  );
  return { providerModeSelection, onProviderModeSelectionChange, selectInteraction };
}
