import {
  type ApprovalRequestId,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@bigbud/contracts";
import { MessageCirclePlus, MinusIcon, XIcon } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { MessagesTimeline } from "~/components/chat/messages/MessagesTimeline";
import type { MarkdownAnchorClick } from "~/components/common/BaseMarkdown";
import { ScrollToBottomPill } from "~/components/chat/common/ScrollToBottomPill";
import { ActivityStatusIndicator } from "~/components/chat/common/ActivityStatusIndicator";
import {
  ThreadActivityIndicator,
  threadActivityLabel,
} from "~/components/chat/common/threadActivityIndicator";
import { useChatFloatingPanelLayer } from "~/components/chat/common/chatFloatingPanel.order";
import { ChatViewComposer } from "~/components/chat/view/chat-view/ChatViewComposer";
import { ChatViewPendingQuestionCard } from "~/components/chat/view/chat-view/ChatViewPendingQuestionCard";
import {
  ThreadComposerSurface,
  type ThreadComposerSurfaceContext,
} from "~/components/chat/view/ThreadComposerSurface";
import { Button } from "~/components/ui/button";
import { SOLID_FLOATING_SURFACE_CLASS_NAME } from "~/components/ui/solidSurface";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { resolveWorkspaceExecutionTargetId } from "~/lib/providerExecutionTargets";
import { cn } from "~/lib/utils";
import { useSideChatStore } from "~/stores/sideChat";
import type { PendingApproval } from "~/logic/session";

import { attachSidecarToComposer, closeSideChat } from "./sideChat.actions";
import {
  SIDE_CHAT_PANEL_POSITION_CLASS_NAME,
  SIDE_CHAT_PANEL_POSITION_STYLE,
  useSideChatLayoutVariables,
} from "./sideChat.layout.hooks";
import { useSideChatAutoScroll } from "./sideChat.scroll.hooks";

function SidecarHeaderAction(props: {
  disabled?: boolean | undefined;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  const button = (
    <Button
      size="icon-xs"
      variant="ghost"
      className="text-muted-foreground/50 hover:text-foreground/70"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.icon}
    </Button>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={<span />}>{button}</TooltipTrigger>
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

export function CompactThreadConversation({
  composerClassName,
  projectPicker,
  renderPendingApproval,
  workspaceRoot,
  onMarkdownAnchorClick,
  ...context
}: ThreadComposerSurfaceContext & {
  composerClassName?: string;
  projectPicker?: ReactNode;
  renderPendingApproval?:
    | ((input: {
        readonly approval: PendingApproval;
        readonly isResponding: boolean;
        readonly onRespondToApproval: (
          requestId: ApprovalRequestId,
          decision: ProviderApprovalDecision,
        ) => Promise<void>;
      }) => ReactNode)
    | undefined;
  workspaceRoot: string | undefined;
  onMarkdownAnchorClick?: ((input: MarkdownAnchorClick) => void) | undefined;
}) {
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const [timelineContent, setTimelineContent] = useState<HTMLDivElement | null>(null);
  const timelineEntries = context.timeline.timelineEntries;
  const pendingRequestId = context.thread.activePendingUserInput?.requestId;
  const pendingQuestionIndex = context.thread.activePendingProgress?.questionIndex;
  // The observed timeline box is h-full, so its size misses the question card appearing or
  // moving to the next question; key the stick-to-bottom on those changes too.
  const contentVersion = useMemo(
    () => [timelineEntries, pendingRequestId, pendingQuestionIndex],
    [timelineEntries, pendingRequestId, pendingQuestionIndex],
  );
  const { onScroll, scrollToBottom, showScrollToBottom } = useSideChatAutoScroll({
    contentElement: timelineContent,
    contentVersion,
    isWorking: context.thread.isWorking,
    scrollContainer,
  });
  const workspaceExecutionTargetId = context.base.activeThread
    ? resolveWorkspaceExecutionTargetId(context.base.activeThread)
    : undefined;

  return (
    <>
      <div className="relative min-h-0 flex-1">
        <div
          ref={setScrollContainer}
          onScroll={onScroll}
          className="h-full min-h-0 overflow-y-auto overscroll-contain px-4 py-3 [scrollbar-gutter:stable]"
        >
          <div ref={setTimelineContent} className="h-full">
            <MessagesTimeline
              emptyChatGreeting={context.timeline.emptyChatGreeting}
              shimmerEmptyChat={context.timeline.shimmerEmptyChat}
              isWorking={context.thread.isWorking}
              activeTurnInProgress={context.interactions.activeTurnInProgress}
              activeTurnStartedAt={context.thread.activeWorkStartedAt}
              scrollContainer={scrollContainer}
              timelineEntries={context.timeline.timelineEntries}
              completionDividerBeforeEntryId={context.timeline.completionDividerBeforeEntryId}
              completionSummary={context.thread.completionSummary}
              turnDiffSummaryByAssistantMessageId={
                context.timeline.turnDiffSummaryByAssistantMessageId
              }
              nowIso={context.thread.nowIso}
              expandedWorkGroups={context.base.expandedWorkGroups}
              onToggleWorkGroup={context.interactions.onToggleWorkGroup}
              activityAccordionOpenById={context.base.activityAccordionOpenById}
              onSetActivityAccordionOpen={context.interactions.onSetActivityAccordionOpen}
              changedFilesExpandedByTurnId={context.base.threadChangedFilesExpandedByTurnId}
              onSetChangedFilesExpanded={(turnId, expanded) => {
                if (!context.base.activeThread) return;
                context.base.setThreadChangedFilesExpanded(
                  context.base.activeThread.id,
                  turnId,
                  expanded,
                );
              }}
              onOpenTurnDiff={() => undefined}
              revertTurnCountByUserMessageId={context.timeline.revertTurnCountByUserMessageId}
              onRevertUserMessage={context.interactions.onRevertUserMessage}
              isRevertingCheckpoint={context.base.isRevertingCheckpoint}
              onImageExpand={context.base.setExpandedImage}
              markdownCwd={workspaceRoot}
              resolvedTheme={context.base.resolvedTheme}
              timestampFormat={context.base.timestampFormat}
              workspaceRoot={workspaceRoot}
              onMarkdownAnchorClick={onMarkdownAnchorClick}
              workspaceExecutionTargetId={workspaceExecutionTargetId}
              serverThreadId={context.base.isServerThread ? context.base.activeThread!.id : null}
            />
            <ChatViewPendingQuestionCard
              thread={context.thread}
              interactions={context.interactions}
              className="pt-2 pb-3"
            />
          </div>
        </div>
        {context.thread.isWorking ||
        context.thread.isCompacting ||
        context.thread.showMemoryReviewStatus ? (
          <ActivityStatusIndicator
            verb={
              context.thread.showMemoryReviewStatus
                ? "Reviewing memory"
                : context.thread.workingVerb
            }
            isCompacting={
              context.thread.showMemoryReviewStatus ? false : context.thread.isCompacting
            }
            activeWorkStartedAt={
              context.thread.showMemoryReviewStatus ? null : context.thread.activeWorkStartedAt
            }
            nowIso={context.thread.nowIso}
          />
        ) : null}
        {showScrollToBottom ? <ScrollToBottomPill onScrollToBottom={scrollToBottom} /> : null}
      </div>
      <div className="px-3 py-2">
        {context.thread.activePendingApproval && renderPendingApproval ? (
          renderPendingApproval({
            approval: context.thread.activePendingApproval,
            isResponding: context.runtime.turnActions.respondingRequestIds.includes(
              context.thread.activePendingApproval.requestId,
            ),
            onRespondToApproval: context.runtime.turnActions.onRespondToApproval,
          })
        ) : (
          <ChatViewComposer
            base={context.base}
            compact
            composer={context.composer}
            thread={context.thread}
            runtime={context.runtime}
            interactions={context.interactions}
            {...(composerClassName ? { className: composerClassName } : {})}
            onOpenOrchestra={() => undefined}
            onOpenReplySource={() => undefined}
          />
        )}
      </div>
      {projectPicker ? (
        <div className="px-3 pb-2">
          <div className="mx-auto w-full max-w-[calc(52rem*2/3)] ps-3">{projectPicker}</div>
        </div>
      ) : null}
    </>
  );
}

function SidecarContent(props: {
  context: ThreadComposerSurfaceContext;
  mainThreadId: ThreadId;
  messageCount: number;
  onFocusMainComposer: () => void;
  onMinimize: () => void;
  threadId: ThreadId;
  workspaceRoot: string | undefined;
}) {
  const { context } = props;
  const activityTone = context.thread.isCompacting ? "compacting" : "running";

  return (
    <>
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-medium text-sm text-foreground/92">Sidecar</span>
          {context.thread.isWorking ? (
            <span
              role="status"
              title={threadActivityLabel(activityTone)}
              className="inline-flex items-center text-info-foreground"
            >
              <span aria-hidden="true" className="inline-flex items-center gap-[3px] pr-1">
                <ThreadActivityIndicator tone={activityTone} />
              </span>
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <SidecarHeaderAction
            label="Add chat as context"
            disabled={props.messageCount === 0}
            icon={<MessageCirclePlus className="size-3.5" />}
            onClick={() => {
              const attached = attachSidecarToComposer({
                mainThreadId: props.mainThreadId,
                sidecarThreadId: props.threadId,
              });
              if (attached) {
                props.onFocusMainComposer();
              }
            }}
          />
          <SidecarHeaderAction
            label="Minimize"
            icon={<MinusIcon className="size-3.5" />}
            onClick={props.onMinimize}
          />
          <SidecarHeaderAction
            label="Close"
            icon={<XIcon className="size-3.5" />}
            onClick={() => void closeSideChat(props.threadId)}
          />
        </div>
      </div>
      <CompactThreadConversation {...context} workspaceRoot={props.workspaceRoot} />
    </>
  );
}

export function FloatingSideChat({
  mainThreadId,
  messageCount,
  onFocusMainComposer,
  threadId,
  workspaceRoot,
}: {
  mainThreadId: ThreadId;
  messageCount: number;
  onFocusMainComposer: () => void;
  threadId: ThreadId;
  workspaceRoot: string | undefined;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const minimize = useSideChatStore((state) => state.minimize);

  useSideChatLayoutVariables(panelRef);
  const { style: layerStyle, ...layerHandlers } = useChatFloatingPanelLayer("sidecar");

  return (
    <div
      ref={panelRef}
      data-chat-focus-scope="true"
      data-chat-floating-panel="sidecar"
      {...layerHandlers}
      className={cn(
        SIDE_CHAT_PANEL_POSITION_CLASS_NAME,
        "flex w-[min(32rem,calc(50%-0.75rem))] flex-col overflow-hidden rounded-[24px] border border-border/80 text-card-foreground shadow-[0_18px_54px_rgba(0,0,0,0.24)]",
        SOLID_FLOATING_SURFACE_CLASS_NAME,
      )}
      style={{ ...SIDE_CHAT_PANEL_POSITION_STYLE, ...layerStyle }}
    >
      <ThreadComposerSurface threadId={threadId}>
        {(context) => (
          <SidecarContent
            context={context}
            mainThreadId={mainThreadId}
            messageCount={messageCount}
            onFocusMainComposer={onFocusMainComposer}
            onMinimize={minimize}
            threadId={threadId}
            workspaceRoot={workspaceRoot}
          />
        )}
      </ThreadComposerSurface>
    </div>
  );
}
