import { type MessageId } from "@bigbud/contracts";
import { providerAttachmentPolicy } from "@bigbud/shared/providerAttachments";
import { useMemo, useRef, useState } from "react";
import { cn } from "~/lib/utils";

import { ContextWindowMeter } from "../../common/ContextWindowMeter";
import { ComposerAttachmentMenu } from "../../composer/ComposerAttachmentMenu";
import { ComposerFooterLeading } from "../../composer/ComposerFooterLeading";
import {
  ComposerListeningBar,
  type ComposerVoiceStatus,
} from "../../composer/ComposerListeningBar";
import { ComposerMicButton, type ComposerMicButtonHandle } from "../../composer/ComposerMicButton";
import { useComposerVoiceTarget } from "../../composer/useComposerVoiceTarget";
import { ComposerVoiceFrame } from "../../composer/ComposerVoiceFrame";
import { ComposerPendingApprovalActions } from "../../composer/ComposerPendingApprovalActions";
import { ComposerPrimaryActions } from "../../composer/ComposerPrimaryActions";
import { ComposerPromptEditor } from "../../composer/ComposerPromptEditor";
import { ComposerReadDialog } from "../../composer/ComposerReadDialog";
import { composerSurfaceStyles } from "../../composer/ComposerSurface.styles";
import { ChatViewComposerPreviews } from "./ChatViewComposerPreviews";
import { useVoiceStore } from "../../../../stores/voice/voice.store";
import { deriveVisiblePromptSuggestion } from "../../../../logic/promptSuggestion.logic";
import { describeThreadBackgroundWork } from "../ChatView.subagents.logic";

import { useChatViewComposerActions } from "./ChatViewComposer.actions";
import { ChatViewComposerHeader } from "./ChatViewComposerHeader";
import { ChatViewComposerMenuLayer } from "./ChatViewComposerMenuLayer";
import { useChatViewComposerSyntheticMenu } from "./ChatViewComposer.syntheticMenu";
import { type ChatViewBaseState } from "./chat-view-base-state.hooks";
import { type ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import { type ChatViewInteractionsState } from "./chat-view-interactions.hooks";
import { type ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { type ChatViewThreadDerivedState } from "./chat-view-thread-derived.hooks";

interface ChatViewComposerProps {
  base: ChatViewBaseState;
  className?: string;
  compact?: boolean | undefined;
  composer: ChatViewComposerDerivedState;
  thread: ChatViewThreadDerivedState;
  runtime: ChatViewRuntimeState;
  interactions: ChatViewInteractionsState;
  onOpenOrchestra: () => void;
  onOpenSideChat?: (() => void) | undefined;
  onOpenReplySource: (messageId: MessageId) => void;
}

export function ChatViewComposer({
  base,
  className,
  compact = false,
  composer,
  thread,
  runtime,
  interactions,
  onOpenOrchestra,
  onOpenSideChat,
  onOpenReplySource,
}: ChatViewComposerProps) {
  const voiceAvailable = useVoiceStore((store) => store.available);
  const voicePreferences = useVoiceStore((store) => store.state?.preferences);
  const isCompactVoiceWindow = window.desktopBridge?.getWindowRole?.() === "compact-chat";
  const previewEnabled = isCompactVoiceWindow
    ? (voicePreferences?.previewFloaty ?? true)
    : (voicePreferences?.previewMain ?? true);
  const attachmentPolicy = providerAttachmentPolicy(composer.selectedProvider);
  const promptHasText = base.prompt.trim().length > 0;
  const backgroundWork = describeThreadBackgroundWork(base.activeThread);
  const hasPendingRequest = thread.isComposerApprovalState || thread.isOpencodePendingUserInputMode;
  const isDefaultComposerState =
    !backgroundWork.hasBackgroundWork &&
    !hasPendingRequest &&
    !interactions.canQueueChat &&
    thread.phase !== "running" &&
    !thread.showPlanFollowUpPrompt;
  const micReplacesSend =
    voiceAvailable && !base.composerSendState.hasSendableContent && isDefaultComposerState;
  const voiceTarget = useComposerVoiceTarget(base.composerEditorRef, base.threadId);
  const [voiceSessionStatus, setVoiceSessionStatus] = useState<ComposerVoiceStatus | null>(null);
  const isRecording = voiceSessionStatus !== null;
  const inlineVoice = hasPendingRequest;
  const [voicePreview, setVoicePreview] = useState<{ stable: string; tentative: string } | null>(
    null,
  );
  const micRef = useRef<ComposerMicButtonHandle>(null);
  const suggestionThread = base.isServerThread ? base.activeThread : undefined;
  const suggestionBlocked =
    thread.isComposerApprovalState ||
    thread.isOpencodePendingUserInputMode ||
    thread.showPlanFollowUpPrompt ||
    base.composerDraft.shellMode;
  const promptSuggestion = useMemo(
    () =>
      suggestionThread && !suggestionBlocked
        ? (deriveVisiblePromptSuggestion(suggestionThread, base.settings.promptSuggestions)
            ?.suggestion ?? null)
        : null,
    [suggestionThread, suggestionBlocked, base.settings.promptSuggestions],
  );
  const {
    insertMention,
    onOpenReadDialog,
    onSubmitReadFiles,
    onSubmitReadUrl,
    onUseHandoffFromMeter,
  } = useChatViewComposerActions({ base, runtime, interactions });
  const {
    onCallAgent,
    onOpenDiscoveryItemSourcePath,
    onSyntheticMenuHighlight,
    onSyntheticMenuSearchChange,
    onSyntheticMenuSelect,
    onUseSkill,
    syntheticMenuHighlightId,
    syntheticMenuItems,
    syntheticMenuKind,
    syntheticMenuRef,
    syntheticMenuSearch,
  } = useChatViewComposerSyntheticMenu({
    composer,
    activeProjectCwd: base.activeProjectCwd,
    insertMention,
  });

  const handoffAvailable = base.isServerThread;
  return (
    <form
      ref={base.composerFormRef}
      onSubmit={interactions.onSend}
      className={cn("mx-auto w-full min-w-0 max-w-[52rem]", className)}
      data-chat-composer-form="true"
      onDragEnter={interactions.onComposerDragEnter}
      onDragOver={interactions.onComposerDragOver}
      onDragLeave={interactions.onComposerDragLeave}
      onDrop={interactions.onComposerDrop}
    >
      <ComposerVoiceFrame
        threadId={inlineVoice ? undefined : base.threadId}
        recording={inlineVoice ? null : voiceSessionStatus}
        preview={voicePreview}
        onFocusChange={voiceTarget.onFocusChange}
        onStop={() => micRef.current?.stopRecording()}
        onCancel={() => micRef.current?.cancelRecording()}
        className={cn(
          composerSurfaceStyles.frame,
          composer.composerProviderState.composerFrameClassName,
        )}
      >
        <div
          className={cn(
            composerSurfaceStyles.surface,
            composerSurfaceStyles.surfaceFocus,
            base.isDragOverComposer
              ? composerSurfaceStyles.surfaceDragOver
              : composerSurfaceStyles.surfaceDefaultBorder,
            composer.composerProviderState.composerSurfaceClassName,
          )}
        >
          <ChatViewComposerHeader
            threadId={base.threadId}
            thread={thread}
            interactions={interactions}
            compact={compact}
          />

          <div
            className={cn(
              composerSurfaceStyles.input.shell,
              compact
                ? composerSurfaceStyles.input.compact
                : thread.hasComposerHeader
                  ? composerSurfaceStyles.input.withHeader
                  : composerSurfaceStyles.input.withoutHeader,
            )}
          >
            <ChatViewComposerMenuLayer
              syntheticMenuKind={syntheticMenuKind}
              syntheticMenuRef={syntheticMenuRef}
              syntheticMenuItems={syntheticMenuItems}
              syntheticMenuHighlightId={syntheticMenuHighlightId}
              syntheticMenuSearch={syntheticMenuSearch}
              composer={composer}
              interactions={interactions}
              resolvedTheme={base.resolvedTheme}
              disabled={false}
              onSyntheticMenuHighlight={onSyntheticMenuHighlight}
              onSyntheticMenuSelect={onSyntheticMenuSelect}
              onSyntheticMenuSearchChange={onSyntheticMenuSearchChange}
              onOpenDiscoveryItemSourcePath={onOpenDiscoveryItemSourcePath}
            />

            <ChatViewComposerPreviews
              base={base}
              composer={composer}
              thread={thread}
              onOpenReplySource={onOpenReplySource}
            />

            <ComposerPromptEditor
              ref={base.composerEditorRef}
              value={base.prompt}
              cursor={base.composerCursor}
              terminalContexts={base.composerTerminalContexts}
              discoveredSkills={composer.discoveredSkills}
              onRemoveTerminalContext={base.removeComposerTerminalContextFromDraft}
              onChange={interactions.composerCommandHandlers.onPromptChange}
              onCommandKeyDown={interactions.composerCommandHandlers.onComposerCommandKey}
              onPaste={interactions.onComposerPaste}
              onFocusChange={voiceTarget.onFocusChange}
              promptSuggestion={promptSuggestion}
              placeholder={
                base.composerDraft.shellMode
                  ? "Enter shell command"
                  : hasPendingRequest
                    ? "Write a chat message to queue"
                    : thread.showPlanFollowUpPrompt && thread.activeProposedPlan
                      ? "Add feedback to refine the plan, or leave this blank to implement it"
                      : thread.phase === "disconnected"
                        ? "What are we working on?"
                        : "Ask anything, @tag files/folders, or use / to show available commands"
              }
              disabled={base.isConnecting}
              {...(compact ? { className: "min-h-9 max-h-20 leading-5", compact: true } : {})}
            />
          </div>

          {thread.activePendingApproval ? (
            <div className="flex items-center justify-end gap-2 px-2.5 pb-2.5 sm:px-3 sm:pb-3">
              <ComposerPendingApprovalActions
                requestId={thread.activePendingApproval.requestId}
                isResponding={runtime.turnActions.respondingRequestIds.includes(
                  thread.activePendingApproval.requestId,
                )}
                sessionApprovalAvailable={thread.activePendingApproval.sessionApprovalAvailable}
                sessionApprovalLabel={thread.activePendingApproval.sessionApprovalLabel}
                onRespondToApproval={runtime.turnActions.onRespondToApproval}
              />
            </div>
          ) : null}
          {
            <div
              data-chat-composer-footer="true"
              data-chat-composer-footer-compact={
                runtime.scrollBehavior.isComposerFooterCompact ? "true" : "false"
              }
              className={cn(
                compact ? composerSurfaceStyles.footer.compact : composerSurfaceStyles.footer.shell,
                runtime.scrollBehavior.isComposerFooterCompact
                  ? composerSurfaceStyles.footer.compactGap
                  : composerSurfaceStyles.footer.defaultGap,
              )}
            >
              <ComposerFooterLeading
                selectedProvider={composer.selectedProvider}
                selectedModelForPickerWithCustomFallback={
                  composer.selectedModelForPickerWithCustomFallback
                }
                lockedProvider={composer.lockedProvider}
                modelSelectionLocked={composer.modelSelectionLocked}
                providerStatuses={composer.providerStatuses}
                workspaceExecutionTargetId={
                  base.activeProject?.workspaceExecutionTargetId ??
                  base.activeProject?.executionTargetId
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
              />
              <div
                data-chat-composer-actions="right"
                data-chat-composer-primary-actions-compact={
                  runtime.scrollBehavior.isComposerPrimaryActionsCompact ? "true" : "false"
                }
                className="flex shrink-0 flex-nowrap items-center justify-end gap-2"
              >
                {isRecording ? (
                  inlineVoice && (
                    <ComposerListeningBar
                      status={voiceSessionStatus ?? "starting"}
                      preview={voicePreview}
                      waveform={voicePreferences?.waveform ?? true}
                      onStop={() => micRef.current?.stopRecording()}
                      onCancel={() => micRef.current?.cancelRecording()}
                    />
                  )
                ) : (
                  <>
                    {thread.activeContextWindow ? (
                      <ContextWindowMeter
                        threadId={base.threadId}
                        usage={thread.activeContextWindow}
                        handoffAvailable={handoffAvailable}
                        onUseHandoff={onUseHandoffFromMeter}
                      />
                    ) : null}
                    {thread.isPreparingWorktree ? (
                      <span className="text-muted-foreground/70 text-xs">
                        Preparing worktree...
                      </span>
                    ) : null}
                    <input
                      ref={interactions.fileInputRef}
                      type="file"
                      multiple
                      className="sr-only"
                      tabIndex={-1}
                      onChange={interactions.onFileInputChange}
                      disabled={!attachmentPolicy.supported}
                    />
                    <ComposerAttachmentMenu
                      onAttachFiles={interactions.onAttachFiles}
                      onOpenReadDialog={onOpenReadDialog}
                      onCallAgent={onCallAgent}
                      onUseSkill={onUseSkill}
                      showAttachFiles={attachmentPolicy.supported}
                      showReadDialog={attachmentPolicy.supported}
                      disabled={base.isConnecting}
                    />
                  </>
                )}
                {/* Always mounted so approval/input transitions keep a live session stoppable. */}
                <span aria-hidden={isRecording} className={isRecording ? "hidden" : ""}>
                  <ComposerMicButton
                    key={base.threadId}
                    ref={micRef}
                    owner={voiceTarget.owner}
                    focusedRef={voiceTarget.focusedRef}
                    readSnapshot={voiceTarget.readSnapshot}
                    onInsertFinal={voiceTarget.insertAtSnapshot}
                    onInsertHere={voiceTarget.insertAtCurrentSelection}
                    previewEnabled={previewEnabled}
                    onPreviewChange={setVoicePreview}
                    onStatusChange={setVoiceSessionStatus}
                    disabled={base.isConnecting}
                  />
                </span>
                {!isRecording &&
                  !micReplacesSend &&
                  (!hasPendingRequest || interactions.canQueueChat) && (
                    <ComposerPrimaryActions
                      compact={runtime.scrollBehavior.isComposerPrimaryActionsCompact}
                      pendingAction={null}
                      queueMessage={interactions.canQueueChat}
                      isRunning={!hasPendingRequest && thread.activeSessionTurnRunning}
                      hasBackgroundWork={
                        !thread.isComposerApprovalState && backgroundWork.hasBackgroundWork
                      }
                      backgroundSubagentCount={backgroundWork.backgroundSubagentCount}
                      showPlanFollowUpPrompt={thread.showPlanFollowUpPrompt}
                      promptHasText={promptHasText}
                      isSendBusy={thread.isSendBusy}
                      isConnecting={base.isConnecting}
                      isPreparingWorktree={thread.isPreparingWorktree}
                      hasSendableContent={base.composerSendState.hasSendableContent}
                      onPreviousPendingQuestion={
                        interactions.pendingUserInputHandlers
                          .onPreviousActivePendingUserInputQuestion
                      }
                      onInterrupt={() => {
                        void runtime.turnActions.onInterrupt();
                      }}
                      onImplementPlanInNewThread={() => {
                        void interactions.planHandlers.onImplementPlanInNewThread();
                      }}
                    />
                  )}
              </div>
            </div>
          }
        </div>
      </ComposerVoiceFrame>
      <ComposerReadDialog
        key={base.threadId}
        open={base.readDocumentDialogOpen}
        onOpenChange={base.setReadDocumentDialogOpen}
        onSubmitUrl={onSubmitReadUrl}
        onSubmitFiles={onSubmitReadFiles}
      />
    </form>
  );
}
