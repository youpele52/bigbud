import { ComposerAccessFollowContext } from "../../common/ComposerAccessFollowParent.context";
import { ComposerFooterLeading } from "../../composer/ComposerFooterLeading";
import { useComposerAccessFollow } from "./ChatViewComposerFooterLeading.accessFollow";
import { ChatViewComposerCollapsedPill } from "./ChatViewComposerCollapsedPill";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

export function ChatViewComposerFooterLeading({
  base,
  composer,
  thread,
  runtime,
  interactions,
  compact,
  collapsed,
  morphClassName,
  placeholder,
  onExpandDraft,
  onOpenOrchestra,
  onOpenSideChat,
}: {
  base: ChatViewBaseState;
  composer: ChatViewComposerDerivedState;
  thread: ChatViewThreadDerivedState;
  runtime: ChatViewRuntimeState;
  interactions: ChatViewInteractionsState;
  compact: boolean;
  collapsed: boolean;
  /** Present only for a collapsible composer; otherwise the leading renders as before. */
  morphClassName?: string | undefined;
  placeholder: string;
  onExpandDraft: (() => void) | undefined;
  onOpenOrchestra: () => void;
  onOpenSideChat?: (() => void) | undefined;
}) {
  const accessFollow = useComposerAccessFollow(base.serverThread, base.composerDraft.runtimeMode);
  const leading = (
    <ComposerAccessFollowContext.Provider value={accessFollow}>
      <ComposerFooterLeading
        selectedProvider={composer.selectedProvider}
        selectedModelForPickerWithCustomFallback={composer.selectedModelForPickerWithCustomFallback}
        lockedProvider={composer.lockedProvider}
        modelSelectionLocked={composer.modelSelectionLocked}
        providerStatuses={composer.providerStatuses}
        workspaceExecutionTargetId={
          base.activeProject?.workspaceExecutionTargetId ?? base.activeProject?.executionTargetId
        }
        modelOptionsByProvider={composer.modelOptionsByProvider}
        composerProviderState={composer.composerProviderState}
        hasThreadStarted={composer.hasThreadStarted}
        planCardOpen={base.planCardOpen}
        planCardLabel={thread.planCardLabel}
        interactionMode={base.interactionMode}
        runtimeMode={base.runtimeMode}
        compact={compact}
        providerTraitsMenuContent={interactions.providerTraitsMenuContent}
        onOpenOrchestra={onOpenOrchestra}
        onOpenSideChat={onOpenSideChat}
        sideChatDisabled={!base.isServerThread}
        onProviderModelSelect={interactions.onProviderModelSelect}
        onProviderUnlock={() => base.setProviderUnlocked(true)}
        onToggleInteractionMode={runtime.toggleInteractionMode}
        onTogglePlanCard={runtime.togglePlanCard}
        onRuntimeModeChange={runtime.handleRuntimeModeChange}
        applyingModes={!!base.serverThread?.pendingSelection}
        providerModeSelection={runtime.providerModeSelection}
        onProviderModeSelectionChange={runtime.onProviderModeSelectionChange}
      />
    </ComposerAccessFollowContext.Provider>
  );
  if (morphClassName === undefined) return leading;
  // The full leading stays laid out under the pill so both states share one footer height.
  return (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] items-center *:col-start-1 *:row-start-1">
      <div className={morphClassName} inert={collapsed}>
        {leading}
      </div>
      {collapsed ? (
        <ChatViewComposerCollapsedPill
          provider={composer.lockedProvider ?? composer.selectedProvider}
          iconClassName={composer.composerProviderState.modelPickerIconClassName}
          placeholder={placeholder}
          onExpandDraft={onExpandDraft}
        />
      ) : null}
    </div>
  );
}
