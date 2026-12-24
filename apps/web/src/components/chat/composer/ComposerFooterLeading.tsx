import { type ComponentProps, type ReactNode, forwardRef } from "react";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ComposerProviderModeDraftChange } from "../common/CompactComposerControlsMenu.types";
import {
  type ExecutionTargetId,
  type ProviderInteractionMode,
  type ProviderKind,
  type RuntimeMode,
} from "@bigbud/contracts";
import type { ServerProvider } from "@bigbud/contracts";
import { ProviderModelPicker } from "../provider/ProviderModelPicker";
import { SESSION_MODEL_LOCKED_REASON } from "../../../models/provider/sessionModelLock.models";
import { CompactComposerControlsMenu } from "../common/CompactComposerControlsMenu";
import { composerSurfaceStyles } from "./ComposerSurface.styles";

type ModelOptionsByProvider = ComponentProps<typeof ProviderModelPicker>["modelOptionsByProvider"];
interface ComposerFooterLeadingProps {
  selectedProvider: ProviderKind;
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ProviderKind | null;
  /** A started session whose adapter cannot switch models in place. */
  modelSelectionLocked?: boolean | undefined;
  providerStatuses: readonly ServerProvider[];
  workspaceExecutionTargetId?: ExecutionTargetId | null | undefined;
  modelOptionsByProvider: ModelOptionsByProvider;
  composerProviderState: {
    modelPickerIconClassName?: string;
  };
  hasThreadStarted: boolean;
  planCardOpen: boolean;
  planCardLabel: string;
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  compact?: boolean;
  providerTraitsMenuContent: ReactNode;
  onOpenOrchestra: () => void;
  onOpenSideChat?: (() => void) | undefined;
  sideChatDisabled?: boolean | undefined;
  onProviderModelSelect: (provider: ProviderKind, model: string, subProviderID?: string) => void;
  onProviderUnlock: () => void;
  onToggleInteractionMode: () => void;
  onTogglePlanCard: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  applyingModes?: boolean | undefined;
  providerModeSelection?: ProviderModeSelection | null | undefined;
  onProviderModeSelectionChange?:
    | ((change: ComposerProviderModeDraftChange | null) => void)
    | undefined;
}

export const ComposerFooterLeading = forwardRef<HTMLDivElement, ComposerFooterLeadingProps>(
  function ComposerFooterLeading(
    {
      selectedProvider,
      selectedModelForPickerWithCustomFallback,
      lockedProvider,
      modelSelectionLocked = false,
      providerStatuses,
      workspaceExecutionTargetId,
      modelOptionsByProvider,
      composerProviderState,
      hasThreadStarted,
      planCardOpen,
      planCardLabel,
      interactionMode,
      runtimeMode,
      compact = false,
      providerTraitsMenuContent,
      onOpenOrchestra,
      onOpenSideChat,
      sideChatDisabled,
      onProviderModelSelect,
      onProviderUnlock,
      onToggleInteractionMode,
      onTogglePlanCard,
      onRuntimeModeChange,
      applyingModes,
      providerModeSelection,
      onProviderModeSelectionChange,
    }: ComposerFooterLeadingProps,
    ref,
  ) {
    return (
      <div ref={ref} className={composerSurfaceStyles.footerLeading}>
        <ProviderModelPicker
          compact
          provider={selectedProvider}
          model={selectedModelForPickerWithCustomFallback}
          lockedProvider={lockedProvider}
          {...(modelSelectionLocked
            ? { modelSelectionLockedReason: SESSION_MODEL_LOCKED_REASON }
            : {})}
          providers={providerStatuses}
          workspaceExecutionTargetId={workspaceExecutionTargetId}
          modelOptionsByProvider={modelOptionsByProvider}
          enableRecentlyUsed
          {...(compact
            ? {
                menuItemClassName: "text-xs",
                modelListGroupLabelClassName: "text-xs",
                modelListItemClassName: "text-xs",
                modelListItemLabelClassName: "text-xs",
              }
            : {})}
          {...(composerProviderState.modelPickerIconClassName
            ? { activeProviderIconClassName: composerProviderState.modelPickerIconClassName }
            : {})}
          onProviderModelChange={onProviderModelSelect}
          {...(hasThreadStarted ? { onProviderUnlock } : {})}
        />

        <CompactComposerControlsMenu
          interactionMode={interactionMode}
          {...(() => {
            const snapshot = providerStatuses.find(
              (provider) => provider.provider === selectedProvider,
            );
            return {
              ...(snapshot?.supportedRuntimeModes
                ? { supportedRuntimeModes: snapshot.supportedRuntimeModes }
                : {}),
              ...(snapshot?.supportedInteractionModes
                ? { supportedInteractionModes: snapshot.supportedInteractionModes }
                : {}),
              ...(snapshot?.unsupportedModeReason
                ? { unsupportedModeReason: snapshot.unsupportedModeReason }
                : {}),
              ...(snapshot?.modeGroups ? { modeGroups: snapshot.modeGroups } : {}),
            };
          })()}
          compact={compact}
          planCardOpen={planCardOpen}
          planCardLabel={planCardLabel}
          runtimeMode={runtimeMode}
          traitsMenuContent={providerTraitsMenuContent}
          onOpenOrchestra={onOpenOrchestra}
          onOpenSideChat={onOpenSideChat}
          sideChatDisabled={sideChatDisabled}
          onToggleInteractionMode={onToggleInteractionMode}
          onTogglePlanCard={onTogglePlanCard}
          onRuntimeModeChange={onRuntimeModeChange}
          applyingModes={applyingModes}
          providerModeSelection={providerModeSelection}
          onProviderModeSelectionChange={onProviderModeSelectionChange}
        />
      </div>
    );
  },
);
