import { type MessageId } from "@bigbud/contracts";
import { providerAttachmentPolicy } from "@bigbud/shared/providerAttachments";
import { useRef, useState } from "react";
import { cn } from "~/lib/utils";

import { ContextWindowMeter } from "../../common/ContextWindowMeter";
import { ComposerAttachmentMenu } from "../../composer/ComposerAttachmentMenu";
import {
  ComposerListeningBar,
  type ComposerVoiceStatus,
} from "../../composer/ComposerListeningBar";
import { ComposerMicButton, type ComposerMicButtonHandle } from "../../composer/ComposerMicButton";
import { useComposerVoiceTarget } from "../../composer/useComposerVoiceTarget";
import { ComposerReadAloudStop } from "../../composer/ComposerReadAloudStop";
import { ComposerVoiceFrame } from "../../composer/ComposerVoiceFrame";
import { ComposerPrimaryActions } from "../../composer/ComposerPrimaryActions";
import { ComposerPromptEditor } from "../../composer/ComposerPromptEditor";
import { ComposerReadDialog } from "../../composer/ComposerReadDialog";
import { composerSurfaceStyles } from "../../composer/ComposerSurface.styles";
import { ChatViewComposerPreviews } from "./ChatViewComposerPreviews";
import { useVoiceStore } from "../../../../stores/voice/voice.store";
import { describeThreadBackgroundWork } from "../ChatView.subagents.logic";

import { useChatViewComposerActions } from "./ChatViewComposer.actions";
import { codexIsolationItem } from "./WorkspaceAccess.isolation";
import {
  type ComposerCollapseMode,
  isComposerTurnActiveForCollapse,
  useChatViewComposerCollapse,
} from "./ChatViewComposer.collapse";
import { chatComposerPlaceholder } from "./ChatViewComposer.placeholder";
import { useChatViewComposerPromptSuggestion } from "./ChatViewComposer.promptSuggestion";
import { ChatViewComposerExpandTarget } from "./ChatViewComposerCollapsedPill";
import { ChatViewComposerFooterLeading } from "./ChatViewComposerFooterLeading";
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
  collapseMode?: ComposerCollapseMode | undefined;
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
  collapseMode,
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
  const promptSuggestion = useChatViewComposerPromptSuggestion({ base, thread });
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
  const collapse = useChatViewComposerCollapse({
    base,
    thread,
    interactions,
    turnActive: isComposerTurnActiveForCollapse({
      defaultComposerState: isDefaultComposerState,
      questionPending: thread.isOpencodePendingUserInputMode,
      hasBackgroundWork: backgroundWork.hasBackgroundWork,
    }),
    voiceActive: isRecording,
    menuOpen: syntheticMenuKind !== null || composer.composerMenuOpen,
    collapseMode,
    compact,
  });
  const { collapsed, morph } = collapse;
  const placeholder = chatComposerPlaceholder({
    shellMode: base.composerDraft.shellMode,
    hasPendingRequest,
    planFeedback: thread.showPlanFollowUpPrompt && Boolean(thread.activeProposedPlan),
    disconnected: thread.phase === "disconnected",
  });
  return (
    <form
      ref={base.composerFormRef}
      onSubmit={interactions.onSend}
      className={cn("mx-auto w-full min-w-0 max-w-[52rem]", morph?.form, className)}
      data-chat-composer-form="true"
      onDragEnter={interactions.onComposerDragEnter}
      onDragOver={interactions.onComposerDragOver}
      onDragLeave={interactions.onComposerDragLeave}
      onDrop={interactions.onComposerDrop}
      {...collapse.formHandlers}
    >
      <ComposerReadAloudStop>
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
            morph?.frame,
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
              morph?.surface,
            )}
          >
            <div ref={collapse.contentRef} className={morph?.content}>
              <div className={morph?.body}>
                <ChatViewComposerHeader
                  threadId={base.threadId}
                  thread={thread}
                  interactions={interactions}
                  compact={compact}
                />

                <div
                  className={cn(
                    composerSurfaceStyles.input.shell,
                    morph?.input,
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

                  <div className={morph?.editor ?? "contents"}>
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
                      placeholder={placeholder}
                      disabled={base.isConnecting}
                      {...(compact
                        ? { className: "min-h-9 max-h-20 leading-5", compact: true }
                        : {})}
                    />
                  </div>
                </div>
              </div>
              <div
                data-chat-composer-footer="true"
                data-chat-composer-footer-compact={
                  runtime.scrollBehavior.isComposerFooterCompact ? "true" : "false"
                }
                className={cn(
                  compact
                    ? composerSurfaceStyles.footer.compact
                    : composerSurfaceStyles.footer.shell,
                  runtime.scrollBehavior.isComposerFooterCompact
                    ? composerSurfaceStyles.footer.compactGap
                    : composerSurfaceStyles.footer.defaultGap,
                  morph?.footer,
                )}
              >
                <ChatViewComposerFooterLeading
                  base={base}
                  composer={composer}
                  thread={thread}
                  runtime={runtime}
                  interactions={interactions}
                  compact={compact}
                  collapsed={collapsed}
                  placeholder={collapse.idle ? placeholder : ""}
                  onExpandDraft={collapse.idle ? undefined : collapse.expand}
                  morphClassName={morph?.footerLeading}
                  onOpenOrchestra={onOpenOrchestra}
                  onOpenSideChat={onOpenSideChat}
                />
                <div
                  data-chat-composer-actions="right"
                  data-chat-composer-primary-actions-compact={
                    runtime.scrollBehavior.isComposerPrimaryActionsCompact ? "true" : "false"
                  }
                  className="flex shrink-0 flex-nowrap items-center justify-end gap-2"
                  inert={collapse.idle}
                >
                  {!isRecording && thread.activeContextWindow && !collapsed ? (
                    <ContextWindowMeter
                      threadId={base.threadId}
                      usage={thread.activeContextWindow}
                      handoffAvailable={base.isServerThread}
                      onUseHandoff={onUseHandoffFromMeter}
                    />
                  ) : null}
                  <div data-pill-actions className="flex shrink-0 items-center gap-2">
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
                          isolationItem={codexIsolationItem(base, composer.selectedProvider)}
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
                      !collapse.idle &&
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
              </div>
            </div>
            {collapse.idle ? <ChatViewComposerExpandTarget onExpand={collapse.expand} /> : null}
          </div>
        </ComposerVoiceFrame>
      </ComposerReadAloudStop>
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
