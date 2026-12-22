import { ACTIVITY_LAYOUT } from "~/constants/activityLayout";
import { buildExpandedImagePreview } from "../common/ExpandedImagePreview";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { Button } from "../../ui/button";
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  ChatPathAttachment,
  ChatProjectAttachment,
} from "../../../models/types/app.types";
import { SubagentsCard } from "../agents/SubagentsCard";
import { ProposedPlanCard } from "../plan/ProposedPlanCard";
import { AnsweredUserInput } from "./AnsweredUserInput";
import {
  TimelineMessageCopyButton,
  TruncatedMessageNotice,
} from "./MessagesTimeline.truncatedMessageNotice";
import { MessageBranchButton } from "../common/MessageBranchButton";
import { MessageReplyButton } from "../common/MessageReplyButton";
import { MessageReplyPreview } from "../common/MessageReplyPreview";
import { MessagesTimelineWorkGroup } from "./MessagesTimeline.workGroup";
import { MessagesTimelineAnnotations } from "./MessagesTimeline.annotations";
import { MessagesTimelineDelegatedProvenance } from "./MessagesTimeline.delegatedProvenance";
import { MessagesTimelineOrigins } from "./MessagesTimeline.origins";
import { UserMessageBody } from "./MessagesTimeline.userMessage";
import {
  type AssistantMessageRow,
  AssistantMessageBody,
} from "./MessagesTimeline.assistantMessage";
import { ThinkingMessageBody } from "./MessagesTimeline.thinking";
import { Undo2Icon } from "lucide-react";
import { deriveDisplayedUserMessageState } from "~/lib/terminalContext";
import { isVideoMimeType } from "~/lib/workspaceFilePreview";
import { attachmentPreviewRoutePath, toAttachmentPreviewUrl } from "~/lib/attachmentPreview";
import { ChatTimestamp } from "../common/ChatTimestamp";
import { cn } from "~/lib/utils";
import { type MessagesTimelineRowContentProps } from "./MessagesTimeline.shared";
import { timelineRowAccordionControl } from "./MessagesTimeline.accordion";
import { ActivityAccordion } from "../common/ActivityAccordion";
import {
  UserFileReferenceChips,
  UserFileSourcePaths,
  UserReferenceChips,
} from "./MessagesTimeline.userAttachments";

export function MessagesTimelineRowContent(props: MessagesTimelineRowContentProps) {
  const {
    row,
    expandedWorkGroups,
    onToggleWorkGroup,
    activityAccordionOpenById,
    onSetActivityAccordionOpen,
    completionSummary,
    turnDiffSummaryByAssistantMessageId,
    changedFilesExpandedByTurnId,
    onSetChangedFilesExpanded,
    onOpenTurnDiff,
    revertTurnCountByUserMessageId,
    onRevertUserMessage,
    isRevertingCheckpoint,
    onImageExpand,
    markdownCwd,
    resolvedTheme,
    nowIso,
    timestampFormat,
    workspaceRoot,
    onMarkdownAnchorClick,
    workspaceExecutionTargetId,
    isWorking,
    onTimelineImageLoad,
    focusedMessageId,
    onReplyToMessage,
    onOpenReplySource,
    onBranchThread,
  } = props;
  const accordion = timelineRowAccordionControl(
    row,
    activityAccordionOpenById,
    onSetActivityAccordionOpen,
  );
  return (
    <div
      className={ACTIVITY_LAYOUT.row}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={row.kind === "message" ? row.message.id : undefined}
      data-message-role={row.kind === "message" ? row.message.role : undefined}
      data-chat-cite-request-id={
        row.kind === "user-input-question" ? row.pendingUserInput.requestId : undefined
      }
    >
      {row.kind === "subagents-history" ? (
        <SubagentsCard agents={row.agents} presentation="accordion" accordion={accordion} />
      ) : null}
      {row.kind === "html-render" && <HtmlRenderFrame content={row.content} />}
      {row.kind === "maintenance-result" && (
        <div
          className="flex items-start gap-2 rounded-lg border border-border/50 bg-muted/20 px-3 py-2"
          data-maintenance-result="true"
        >
          <span className="shrink-0 pt-0.5 text-xs font-medium text-muted-foreground">
            Maintenance
          </span>
          <div className="min-w-0">
            <p className="text-xs leading-5 text-foreground/85">{row.summary}</p>
            <p className="text-xs text-muted-foreground/70">
              {row.outcome === "verified-resolved"
                ? "Resolved"
                : row.outcome === "waiting-for-activation"
                  ? "Waiting for activation"
                  : row.outcome === "blocked"
                    ? "Unable to continue"
                    : "Needs review"}
            </p>
          </div>
        </div>
      )}
      {row.kind === "work" && (
        <MessagesTimelineWorkGroup
          row={row}
          isExpanded={expandedWorkGroups[row.id] ?? false}
          onToggleWorkGroup={onToggleWorkGroup}
          executionTargetId={workspaceExecutionTargetId}
          workspaceRoot={markdownCwd ?? workspaceRoot}
          accordion={accordion}
          activityAccordionOpenById={activityAccordionOpenById}
          onSetActivityAccordionOpen={onSetActivityAccordionOpen}
        />
      )}
      {row.kind === "message" &&
        row.message.role === "user" &&
        (() => {
          const allAttachments = row.message.attachments ?? [];
          const userImages = allAttachments.filter(
            (a): a is ChatImageAttachment => a.type === "image",
          );
          const userVideos = allAttachments.filter(
            (attachment): attachment is ChatFileAttachment =>
              attachment.type === "file" && isVideoMimeType(attachment.mimeType),
          );
          const userThreadReferences = allAttachments.filter(
            (a): a is Extract<(typeof allAttachments)[number], { type: "thread" }> =>
              a.type === "thread",
          );
          const userProjectReferences = allAttachments.filter(
            (a): a is ChatProjectAttachment => a.type === "project",
          );
          const userFileReferences = allAttachments.filter(
            (a): a is ChatFileAttachment | ChatPathAttachment =>
              (a.type === "file" && !isVideoMimeType(a.mimeType)) || a.type === "path",
          );
          const userFilesWithSourcePath = userFileReferences.filter(
            (file): file is ChatFileAttachment & { sourcePath: string } =>
              file.type === "file" &&
              typeof file.sourcePath === "string" &&
              file.sourcePath.length > 0,
          );
          const displayedUserMessage = deriveDisplayedUserMessageState(row.message.text);
          return (
            <div
              className="group flex flex-col items-end gap-1"
              data-scroll-anchor="true"
              data-user-message-row
            >
              <div
                className={cn(
                  "max-w-[80%] rounded-2xl rounded-br-sm border border-border bg-secondary px-4 py-3 transition-colors duration-300",
                  focusedMessageId === row.message.id ? "border-primary/70 bg-secondary/85" : "",
                )}
              >
                {row.message.replyTo ? (
                  <div className="mb-2">
                    <MessageReplyPreview
                      replyTarget={row.message.replyTo}
                      onClick={() => onOpenReplySource(row.message.replyTo!.messageId)}
                      className="bg-background/30"
                    />
                  </div>
                ) : null}
                {userImages.length > 0 && (
                  <div className="mb-2 grid max-w-[420px] grid-cols-2 gap-2">
                    {userImages.map((image) => (
                      <div
                        key={image.id}
                        className="overflow-hidden rounded-lg border border-border/80 bg-background/70"
                      >
                        {image.previewUrl ? (
                          <button
                            type="button"
                            className="h-full w-full cursor-zoom-in"
                            aria-label={`Preview ${image.name}`}
                            onClick={() => {
                              const preview = buildExpandedImagePreview(userImages, image.id);
                              if (!preview) return;
                              onImageExpand(preview);
                            }}
                          >
                            <img
                              src={image.previewUrl}
                              alt={image.name}
                              className="h-full max-h-[220px] w-full object-cover"
                              onLoad={onTimelineImageLoad}
                              onError={onTimelineImageLoad}
                            />
                          </button>
                        ) : (
                          <div className="flex min-h-[72px] items-center justify-center px-2 py-3 text-center text-[11px] text-muted-foreground/70">
                            {image.name}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {userVideos.length > 0 && (
                  <div className="mb-2 flex max-w-[420px] flex-col gap-2">
                    {userVideos.map((video) => (
                      <div
                        key={video.id}
                        className="overflow-hidden rounded-lg border border-border/80 bg-background/70"
                      >
                        <video
                          src={toAttachmentPreviewUrl(attachmentPreviewRoutePath(video.id))}
                          controls
                          playsInline
                          preload="metadata"
                          className="max-h-[280px] w-full bg-black"
                          aria-label={video.name}
                        >
                          <track kind="captions" />
                        </video>
                      </div>
                    ))}
                  </div>
                )}
                <MessagesTimelineOrigins segments={row.message.originSegments} />
                <UserFileReferenceChips
                  files={userFileReferences}
                  markdownCwd={markdownCwd}
                  resolvedTheme={resolvedTheme}
                />
                <UserReferenceChips
                  threads={userThreadReferences}
                  projects={userProjectReferences}
                />
                <UserFileSourcePaths
                  files={userFilesWithSourcePath}
                  markdownCwd={markdownCwd}
                  resolvedTheme={resolvedTheme}
                />
                {displayedUserMessage.readDocument && (
                  <div className="mb-2 rounded-lg border border-border/50 bg-background/35 px-3 py-2">
                    <div className="space-y-1 text-xs text-muted-foreground/70">
                      <div className="font-medium text-foreground/85">
                        {displayedUserMessage.readDocument.title ?? "Read document"}
                      </div>
                      <div className="break-all">
                        <span className="text-muted-foreground/55">Source:</span>{" "}
                        {displayedUserMessage.readDocument.sourceUrl}
                      </div>
                      {displayedUserMessage.readDocument.resolvedUrl !==
                      displayedUserMessage.readDocument.sourceUrl ? (
                        <div className="break-all">
                          <span className="text-muted-foreground/55">Resolved:</span>{" "}
                          {displayedUserMessage.readDocument.resolvedUrl}
                        </div>
                      ) : null}
                    </div>
                    <ActivityAccordion
                      variant="compact"
                      title="Extracted contents"
                      className="mt-2"
                    >
                      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/40 bg-background/45 p-2 font-mono text-[11px] leading-relaxed text-foreground/80">
                        {displayedUserMessage.readDocument.text}
                      </pre>
                    </ActivityAccordion>
                  </div>
                )}
                <MessagesTimelineAnnotations annotations={displayedUserMessage.annotations} />
                <MessagesTimelineDelegatedProvenance
                  provenance={displayedUserMessage.delegatedThreadProvenance}
                />
                {(displayedUserMessage.visibleText.trim().length > 0 ||
                  displayedUserMessage.contexts.length > 0) && (
                  <UserMessageBody
                    text={displayedUserMessage.visibleText}
                    sourceText={row.message.text}
                    preferredProvider={props.preferredProvider}
                    terminalContexts={displayedUserMessage.contexts}
                    cwd={markdownCwd}
                  />
                )}
                <TruncatedMessageNotice message={row.message} />
              </div>
              <div
                data-message-footer="user"
                className="flex max-w-full flex-wrap items-center justify-end gap-1.5 px-1 opacity-0 transition-opacity duration-200 focus-within:opacity-100 group-hover:opacity-100"
              >
                <p className="min-w-0 max-w-full break-words text-xs text-muted-foreground/50">
                  <ChatTimestamp
                    createdAt={row.message.createdAt}
                    timestampFormat={timestampFormat}
                  />
                </p>
                {displayedUserMessage.copyText && (
                  <TimelineMessageCopyButton
                    message={row.message}
                    text={displayedUserMessage.copyText}
                  />
                )}
                <MessageReplyButton onClick={() => onReplyToMessage(row.message.id)} />
                {onBranchThread ? (
                  <MessageBranchButton onClick={() => onBranchThread(row.message.id)} />
                ) : null}
                {revertTurnCountByUserMessageId.has(row.message.id) && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={isRevertingCheckpoint || isWorking}
                    onClick={() => onRevertUserMessage(row.message.id)}
                    title="Revert to this message"
                  >
                    <Undo2Icon className="size-3" />
                  </Button>
                )}
              </div>
            </div>
          );
        })()}
      {row.kind === "message" && row.message.role === "assistant" && (
        <AssistantMessageBody
          row={row as AssistantMessageRow}
          completionSummary={completionSummary}
          turnDiffSummaryByAssistantMessageId={turnDiffSummaryByAssistantMessageId}
          changedFilesExpandedByTurnId={changedFilesExpandedByTurnId}
          onSetChangedFilesExpanded={onSetChangedFilesExpanded}
          activityAccordionOpenById={activityAccordionOpenById}
          onSetActivityAccordionOpen={onSetActivityAccordionOpen}
          onOpenTurnDiff={onOpenTurnDiff}
          markdownCwd={markdownCwd}
          onMarkdownAnchorClick={onMarkdownAnchorClick}
          resolvedTheme={resolvedTheme}
          nowIso={nowIso}
          timestampFormat={timestampFormat}
          focusedMessageId={focusedMessageId}
          onReplyToMessage={onReplyToMessage}
          onOpenReplySource={onOpenReplySource}
          onBranchThread={onBranchThread}
        />
      )}
      {row.kind === "thinking" && (
        <ThinkingMessageBody
          row={row}
          markdownCwd={markdownCwd}
          onMarkdownAnchorClick={onMarkdownAnchorClick}
          timestampFormat={timestampFormat}
          accordion={accordion}
        />
      )}
      {row.kind === "proposed-plan" && (
        <div className="min-w-0 px-1">
          <ProposedPlanCard
            planMarkdown={row.proposedPlan.planMarkdown}
            cwd={markdownCwd}
            workspaceRoot={workspaceRoot}
            onMarkdownAnchorClick={onMarkdownAnchorClick}
            workspaceExecutionTargetId={workspaceExecutionTargetId}
          />
        </div>
      )}

      {/* Pending questions live in the panel above the composer; answered ones are accordions. */}
      {row.kind === "user-input-question" && row.answers && (
        <div className="min-w-0">
          <AnsweredUserInput
            input={row.pendingUserInput}
            answers={row.answers}
            answeredAt={row.answeredAt ?? row.createdAt}
            timestampFormat={timestampFormat}
            accordion={accordion}
          />
        </div>
      )}
    </div>
  );
}
