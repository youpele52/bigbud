import { resolveNewThreadModes } from "~/models/provider/providerModeDefaults.models";
import { useProviderModeDraftStore } from "~/stores/composer/providerModeDraft.store";
import { validateProviderModeSelection } from "@bigbud/shared/providerModes";
import { PROVIDER_DISPLAY_NAMES, type ModelSelection, type ProviderKind } from "@bigbud/contracts";
import { useCallback, useRef, useState } from "react";

import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import type { ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import type { ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { resolveAppModelSelection, resolveSelectableProvider } from "~/models/provider";
import { isLockedSessionModelChange } from "~/models/provider/sessionModelLock.models";
import { providerSupportsSubProviderID } from "../ChatView.modelSelection.logic";
import { useThreadActions } from "~/hooks/useThreadActions";
import { HandoffError } from "~/lib/handoff";
import { branchThreadWithHandoffJob } from "~/lib/handoffJobs";
import { toastManager } from "~/components/ui/toast";

export interface PendingProviderSwitchConfirmation {
  targetLabel: string;
  nextModelSelection: ModelSelection;
}

export type ProviderSwitchBranchMode = "handoff" | "conversation";

interface UseChatViewProviderSwitchInput {
  base: ChatViewBaseState;
  composer: ChatViewComposerDerivedState;
  runtime: ChatViewRuntimeState;
}

export function providerSwitchTargetLabel(provider: ProviderKind): string {
  return PROVIDER_DISPLAY_NAMES[provider];
}

import { resolveProviderSwitchRuntimeMode } from "./chat-view-provider-switch.logic";

export {
  resolveProviderSwitchRuntimeMode,
  resolveInheritedFullAccessDowngrade,
} from "./chat-view-provider-switch.logic";

export function useChatViewProviderSwitch({
  base,
  composer,
  runtime,
}: UseChatViewProviderSwitchInput) {
  const [pendingProviderSwitchConfirmation, setPendingProviderSwitchConfirmation] =
    useState<PendingProviderSwitchConfirmation | null>(null);
  const [branchMode, setBranchMode] = useState<ProviderSwitchBranchMode>("handoff");
  const [isGeneratingHandoff, setIsGeneratingHandoff] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const handoffInProgressRef = useRef(false);
  const { branchThread } = useThreadActions();

  const branchThreadForProviderChange = useCallback(
    async (nextModelSelection: ModelSelection) => {
      if (!base.activeThread || !base.isServerThread) {
        runtime.scheduleComposerFocus();
        return;
      }

      const branchedThreadId = await branchThread(base.activeThread.id, {
        modelSelection: nextModelSelection,
        navigateToBranch: true,
      });

      if (branchedThreadId) {
        base.setStickyComposerModelSelection(nextModelSelection);
      }

      runtime.scheduleComposerFocus();
    },
    [base, branchThread, runtime],
  );

  const branchThreadWithHandoff = useCallback(
    async (
      nextModelSelection: ModelSelection,
      options?: {
        readonly focus?: string;
        readonly closeConfirmationOnStart?: boolean;
      },
    ) => {
      if (!base.activeThread || !base.isServerThread) {
        runtime.scheduleComposerFocus();
        return;
      }
      if (handoffInProgressRef.current) {
        return;
      }
      handoffInProgressRef.current = true;
      setIsGeneratingHandoff(true);
      setHandoffError(null);
      let progressToastId: ReturnType<typeof toastManager.add> | null = null;

      try {
        if (options?.closeConfirmationOnStart) {
          setPendingProviderSwitchConfirmation(null);
        }
        const sourceThreadId = base.activeThread.id;
        progressToastId = toastManager.add({
          type: "loading",
          title: "Preparing handoff",
          description: "bigbud is generating a handoff document in the background.",
        });
        const branchedThreadId = await branchThreadWithHandoffJob({
          sourceThreadId,
          nextModelSelection,
          ...(options?.focus ? { focus: options.focus } : {}),
          branchThread,
        });
        toastManager.update(progressToastId, {
          type: "success",
          title: "Handoff ready",
          description: "A new branch was created from the generated handoff.",
        });
        if (branchedThreadId) {
          base.setStickyComposerModelSelection(nextModelSelection);
        }
      } catch (err) {
        const message = err instanceof HandoffError ? err.message : "Could not generate handoff.";
        setHandoffError(message);
        if (progressToastId !== null) {
          toastManager.update(progressToastId, {
            type: "error",
            title: "Handoff failed",
            description: message,
          });
        }
        if (progressToastId === null) {
          toastManager.add({
            type: "error",
            title: "Handoff failed",
            description: message,
          });
        }
        setIsGeneratingHandoff(false);
        handoffInProgressRef.current = false;
        return;
      }

      setIsGeneratingHandoff(false);
      handoffInProgressRef.current = false;
      runtime.scheduleComposerFocus();
    },
    [base, branchThread, runtime],
  );

  const onProviderModelSelect = useCallback(
    async (provider: ProviderKind, model: string, subProviderID?: string) => {
      if (!base.activeThread) return;
      const resolvedProvider = resolveSelectableProvider(composer.providerStatuses, provider);
      // Keyboard, slash-menu and programmatic paths must not record a model the pinned
      // session cannot run, so reject before any draft or sticky preference mutation.
      if (
        isLockedSessionModelChange({
          modelSelectionLocked: composer.modelSelectionLocked,
          lockedProvider: composer.lockedProvider,
          provider: resolvedProvider,
        })
      ) {
        return;
      }
      const resolvedModel = resolveAppModelSelection(
        resolvedProvider,
        base.settings,
        composer.providerStatuses,
        model,
      );
      const matchedServerModel = composer.modelOptionsByProvider[resolvedProvider]?.find(
        (entry) =>
          entry.slug === resolvedModel &&
          (!providerSupportsSubProviderID(resolvedProvider) ||
            entry.subProviderID === subProviderID),
      );
      const nextModelSelection: ModelSelection = {
        provider: resolvedProvider,
        model: resolvedModel,
        ...(providerSupportsSubProviderID(resolvedProvider) && matchedServerModel?.subProviderID
          ? { subProviderID: matchedServerModel.subProviderID }
          : {}),
      };
      const boundProvider = composer.sessionProvider ?? composer.threadProvider;
      const shouldBranchOnProviderChange =
        composer.hasThreadStarted && boundProvider !== null && resolvedProvider !== boundProvider;

      if (shouldBranchOnProviderChange) {
        setBranchMode("handoff");
        setHandoffError(null);
        setPendingProviderSwitchConfirmation({
          targetLabel: providerSwitchTargetLabel(resolvedProvider),
          nextModelSelection,
        });
        return;
      }

      setPendingProviderSwitchConfirmation(null);
      base.setComposerDraftModelSelection(base.activeThread.id, nextModelSelection);
      base.setStickyComposerModelSelection(nextModelSelection);
      const targetStatus = composer.providerStatuses.find(
        (status) => status.provider === resolvedProvider,
      );
      if (
        base.isLocalDraftThread &&
        composer.selectedProvider !== resolvedProvider &&
        targetStatus?.modeGroups?.length
      ) {
        const id = base.activeThread.id;
        const remembered = useProviderModeDraftStore.getState().byThreadId[id]?.[resolvedProvider];
        const next =
          remembered &&
          !validateProviderModeSelection(targetStatus.modeGroups, remembered.selection).length
            ? remembered
            : resolveNewThreadModes(resolvedProvider, id);
        if (next) {
          const { runtimeMode, interactionMode } = next;
          base.setComposerDraftRuntimeMode(id, runtimeMode);
          base.setComposerDraftInteractionMode(id, interactionMode);
          base.setDraftThreadContext(id, { runtimeMode, interactionMode });
          runtime.scheduleComposerFocus();
          return;
        }
      }
      const nextRuntimeMode = resolveProviderSwitchRuntimeMode({
        supportedRuntimeModes: targetStatus?.supportedRuntimeModes,
        currentRuntimeMode: base.runtimeMode,
        modeGroups: targetStatus?.modeGroups,
      });
      if (nextRuntimeMode) {
        base.setComposerDraftRuntimeMode(base.activeThread.id, nextRuntimeMode);
        if (base.isLocalDraftThread) {
          base.setDraftThreadContext(base.activeThread.id, { runtimeMode: nextRuntimeMode });
        }
      }
      runtime.scheduleComposerFocus();
    },
    [base, composer, runtime],
  );

  const onConfirmPendingProviderSwitch = useCallback(() => {
    if (!pendingProviderSwitchConfirmation) {
      return;
    }

    const nextModelSelection = pendingProviderSwitchConfirmation.nextModelSelection;

    if (branchMode === "conversation") {
      setPendingProviderSwitchConfirmation(null);
      void branchThreadForProviderChange(nextModelSelection);
      return;
    }

    void branchThreadWithHandoff(nextModelSelection, {
      focus: `Continue this work in a new ${pendingProviderSwitchConfirmation.targetLabel} branch.`,
      closeConfirmationOnStart: true,
    });
  }, [
    branchMode,
    branchThreadForProviderChange,
    branchThreadWithHandoff,
    pendingProviderSwitchConfirmation,
  ]);

  const onDismissPendingProviderSwitch = useCallback(() => {
    setPendingProviderSwitchConfirmation(null);
    setHandoffError(null);
    setIsGeneratingHandoff(false);
    runtime.scheduleComposerFocus();
  }, [runtime]);

  const onCreateHandoffBranch = useCallback(
    async (nextModelSelection: ModelSelection, focus?: string) => {
      await branchThreadWithHandoff(nextModelSelection, focus ? { focus } : undefined);
    },
    [branchThreadWithHandoff],
  );

  return {
    pendingProviderSwitchConfirmation,
    branchMode,
    setBranchMode,
    isGeneratingHandoff,
    handoffError,
    onCreateHandoffBranch,
    onProviderModelSelect,
    onConfirmPendingProviderSwitch,
    onDismissPendingProviderSwitch,
  };
}
