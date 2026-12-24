import {
  type ModelSelection,
  type ProviderKind,
  type ServerProvider,
  type ServerProviderModel,
} from "@bigbud/contracts";
import { useEffect, useMemo, useState } from "react";

import { normalizeModelSlug } from "@bigbud/shared/model";
import { isReadOnlyProviderThread, isActiveModelSelection } from "@bigbud/shared/providerLifecycle";
import {
  createModelSelection,
  getProviderModels,
  resolveSelectableProvider,
  resolveStartupSelectableProvider,
} from "../../../../models/provider";
import { useEffectiveComposerModelState } from "../../../../stores/composer";
import { useRecentlyUsedModels } from "../../../../hooks/useRecentlyUsedModels";
import { AVAILABLE_PROVIDER_OPTIONS } from "../../provider/ProviderModelPicker";
import {
  getComposerProviderFallback,
  isComposerProviderVisible,
} from "../../../../models/provider/composerVisibility.models";
import {
  nextPinnedComposerProvider,
  type PinnedComposerProvider,
  resolveAutomaticComposerProvider,
} from "../../../../models/provider/composerAutomaticProvider.models";
import { isSessionModelSelectionLocked } from "../../../../models/provider/sessionModelLock.models";
import { getComposerProviderState } from "../../provider/composerProviderRegistry";
import { getProviderDescriptor, PROVIDER_DESCRIPTORS } from "../../provider/providerDescriptors";
import { getModelSelectionSubProviderID, modelPickerValue } from "../ChatView.modelSelection.logic";
import { threadHasStarted } from "../ChatView.logic";
import { resolveInheritedFullAccessDowngrade } from "./chat-view-provider-switch.logic";

import type { ChatViewBaseState } from "./chat-view-base-state.hooks";

export function useComposerProviderState(
  base: ChatViewBaseState,
  providerStatuses: ReadonlyArray<ServerProvider>,
) {
  const recentUsages = useRecentlyUsedModels();
  const [pinnedAutomaticProvider, setPinnedAutomaticProvider] =
    useState<PinnedComposerProvider | null>(null);
  const sessionProvider = base.activeThread?.session?.provider ?? null;
  const selectedProviderByThreadId = base.composerDraft.activeProvider ?? null;
  const threadSelection = isActiveModelSelection(base.activeThread?.modelSelection)
    ? base.activeThread.modelSelection
    : undefined;
  const projectSelection = isActiveModelSelection(base.activeProject?.defaultModelSelection)
    ? base.activeProject.defaultModelSelection
    : undefined;
  const threadProvider = threadSelection?.provider ?? projectSelection?.provider ?? null;
  const hasThreadStarted = threadHasStarted(base.activeThread);
  const lockedProvider: ProviderKind | null =
    hasThreadStarted && !base.providerUnlocked
      ? sessionProvider !== "unknown"
        ? (sessionProvider ?? threadProvider ?? selectedProviderByThreadId ?? null)
        : null
      : null;
  const modelSelectionLocked = isSessionModelSelectionLocked({
    hasThreadStarted,
    lockedProvider,
    providers: providerStatuses,
  });

  const explicitProvider = selectedProviderByThreadId ?? threadProvider;
  // A new chat with no explicit choice (new drafts normally inherit the sticky provider) follows
  // the loaded, recently used or signed-in provider, pinned once the draft has content.
  const liveAutomaticProvider =
    explicitProvider === null && !hasThreadStarted
      ? getComposerProviderFallback(
          providerStatuses,
          base.settings.hiddenComposerProviders,
          recentUsages,
        )
      : null;
  const automaticProvider = resolveAutomaticComposerProvider(
    liveAutomaticProvider,
    pinnedAutomaticProvider,
    base.threadId,
  );
  const hasDraftContent =
    base.composerDraft.prompt.trim().length > 0 ||
    base.composerDraft.images.length > 0 ||
    base.composerDraft.files.length > 0;
  useEffect(() => {
    const next = nextPinnedComposerProvider({
      pinned: pinnedAutomaticProvider,
      live: liveAutomaticProvider,
      threadId: base.threadId,
      hasDraftContent,
    });
    if (next !== pinnedAutomaticProvider) setPinnedAutomaticProvider(next);
  }, [base.threadId, hasDraftContent, liveAutomaticProvider, pinnedAutomaticProvider]);
  const requestedProvider = explicitProvider ?? automaticProvider ?? "codex";
  const hiddenRequestedProvider = !isComposerProviderVisible(
    requestedProvider,
    base.settings.hiddenComposerProviders,
  );
  const composerProviderFallback =
    lockedProvider === null && hiddenRequestedProvider
      ? getComposerProviderFallback(
          providerStatuses,
          base.settings.hiddenComposerProviders,
          recentUsages,
        )
      : null;
  const unlockedSelectedProvider = hasThreadStarted
    ? resolveSelectableProvider(providerStatuses, requestedProvider)
    : resolveStartupSelectableProvider(providerStatuses, requestedProvider);
  const selectedProvider: ProviderKind =
    lockedProvider ?? composerProviderFallback ?? unlockedSelectedProvider;

  const { modelOptions: composerModelOptions, selectedModel } = useEffectiveComposerModelState({
    threadId: base.threadId,
    providers: providerStatuses,
    selectedProvider,
    threadModelSelection: threadSelection,
    projectModelSelection: projectSelection,
    settings: base.settings,
  });

  const selectedProviderModels = getProviderModels(providerStatuses, selectedProvider);
  const selectedDraftOrThreadModelSelection =
    base.composerDraft.modelSelectionByProvider[selectedProvider] ??
    (base.activeThread?.modelSelection.provider === selectedProvider
      ? base.activeThread.modelSelection
      : null) ??
    (base.activeProject?.defaultModelSelection?.provider === selectedProvider
      ? base.activeProject.defaultModelSelection
      : null);

  const composerProviderState = useMemo(
    () =>
      getComposerProviderState({
        provider: selectedProvider,
        model: selectedModel,
        models: selectedProviderModels,
        prompt: base.prompt,
        modelOptions: composerModelOptions,
        subProviderID: getModelSelectionSubProviderID(selectedDraftOrThreadModelSelection),
      }),
    [
      base.prompt,
      composerModelOptions,
      selectedDraftOrThreadModelSelection,
      selectedModel,
      selectedProvider,
      selectedProviderModels,
    ],
  );

  const selectedPromptEffort = composerProviderState.promptEffort;
  const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
  const selectedModelSelection = useMemo<ModelSelection>(() => {
    const baseSelection = createModelSelection(
      selectedProvider,
      selectedModel,
      selectedModelOptionsForDispatch,
    );
    if (getProviderDescriptor(selectedProvider).supportsSubProviderID) {
      const currentSubProviderID = getModelSelectionSubProviderID(
        selectedDraftOrThreadModelSelection,
      );
      const matched = selectedProviderModels.find(
        (model) =>
          model.slug === selectedModel &&
          (currentSubProviderID === null || model.subProviderID === currentSubProviderID),
      );
      if (matched?.subProviderID) {
        return { ...baseSelection, subProviderID: matched.subProviderID } as ModelSelection;
      }
      if (currentSubProviderID !== null) {
        return { ...baseSelection, subProviderID: currentSubProviderID } as ModelSelection;
      }
    }
    return baseSelection;
  }, [
    selectedDraftOrThreadModelSelection,
    selectedModel,
    selectedModelOptionsForDispatch,
    selectedProvider,
    selectedProviderModels,
  ]);

  const selectedModelForPicker = modelPickerValue(selectedModelSelection);

  useEffect(() => {
    if (base.isServerThread && isReadOnlyProviderThread(base.activeThread)) return;
    if (!composerProviderFallback || !base.activeThread || lockedProvider !== null) return;
    base.setComposerDraftModelSelection(base.activeThread.id, selectedModelSelection);
    base.setStickyComposerModelSelection(selectedModelSelection);
  }, [base, composerProviderFallback, lockedProvider, selectedModelSelection]);

  // Existing, continued and cloned Muse threads never re-pick their provider,
  // so an inherited global-default full-access mode must downgrade here, on
  // load, through the same draft setters a manual Access change uses (the
  // next send persists it via thread.runtime-mode.set). Stricter user-chosen
  // modes are left untouched and stay explicitly blocked.
  useEffect(() => {
    if (!base.activeThread) return;
    const clamped = resolveInheritedFullAccessDowngrade({
      supportedRuntimeModes: providerStatuses.find((status) => status.provider === selectedProvider)
        ?.supportedRuntimeModes,
      currentRuntimeMode: base.runtimeMode,
    });
    if (!clamped) return;
    base.setComposerDraftRuntimeMode(base.activeThread.id, clamped);
    if (base.isLocalDraftThread) {
      base.setDraftThreadContext(base.activeThread.id, { runtimeMode: clamped });
    }
  }, [base, providerStatuses, selectedProvider]);
  const modelOptionsByProvider = useMemo<Record<ProviderKind, ReadonlyArray<ServerProviderModel>>>(
    () =>
      Object.fromEntries(
        PROVIDER_DESCRIPTORS.map((descriptor) => [
          descriptor.provider,
          getProviderModels(providerStatuses, descriptor.provider),
        ]),
      ) as Record<ProviderKind, ReadonlyArray<ServerProviderModel>>,
    [providerStatuses],
  );
  const activeProviderStatus = useMemo(
    () => providerStatuses.find((status) => status.provider === selectedProvider) ?? null,
    [selectedProvider, providerStatuses],
  );

  const selectedModelForPickerWithCustomFallback = useMemo(() => {
    const currentOptions = modelOptionsByProvider[selectedProvider];
    if (getProviderDescriptor(selectedProvider).catalogAuthoritative) {
      // Keep stale catalog values visible but never normalize them into a
      // synthetic custom option. The next picker choice must come from the catalog.
      return selectedModelForPicker;
    }
    return currentOptions.some(
      (option) =>
        modelPickerValue({
          provider: selectedProvider,
          model: option.slug,
          ...(option.subProviderID ? { subProviderID: option.subProviderID } : {}),
        } as ModelSelection) === selectedModelForPicker,
    )
      ? selectedModelForPicker
      : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
  }, [modelOptionsByProvider, selectedModelForPicker, selectedProvider]);

  const searchableModelOptions = useMemo(
    () =>
      AVAILABLE_PROVIDER_OPTIONS.filter(
        (option) =>
          // A pinned session offers no model choices; the picker explains why.
          !modelSelectionLocked &&
          (lockedProvider === null || option.value === lockedProvider) &&
          isComposerProviderVisible(option.value, base.settings.hiddenComposerProviders),
      ).flatMap((option) =>
        modelOptionsByProvider[option.value].map(({ slug, name, subProviderID, group }) => ({
          provider: option.value,
          providerLabel: option.label,
          slug,
          name,
          subProviderID,
          searchSlug: slug.toLowerCase(),
          searchName: name.toLowerCase(),
          searchProvider: option.label.toLowerCase(),
          searchGroup: group?.toLowerCase() ?? "",
        })),
      ),
    [
      base.settings.hiddenComposerProviders,
      lockedProvider,
      modelOptionsByProvider,
      modelSelectionLocked,
    ],
  );

  return {
    sessionProvider,
    selectedProviderByThreadId,
    threadProvider,
    hasThreadStarted,
    lockedProvider,
    modelSelectionLocked,
    selectedProvider,
    composerModelOptions,
    selectedModel,
    selectedProviderModels,
    selectedDraftOrThreadModelSelection,
    composerProviderState,
    selectedPromptEffort,
    selectedModelOptionsForDispatch,
    selectedModelSelection,
    selectedModelForPicker,
    modelOptionsByProvider,
    activeProviderStatus,
    selectedModelForPickerWithCustomFallback,
    searchableModelOptions,
  };
}
