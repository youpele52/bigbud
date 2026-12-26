import { memo, useRef } from "react";
import { TrafficJam01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowUpIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { useComposerEscapeStop } from "./ComposerEscapeStop.hooks";
import { ComposerEscapeStopHint } from "./ComposerEscapeStopHint";
import { useReadAloudOwnsEscape } from "./ComposerReadAloudStop";
import { useConfirmedThreadStop } from "./ComposerStopConfirmation";

interface PendingActionState {
  questionIndex: number;
  isLastQuestion: boolean;
  canAdvance: boolean;
  isResponding: boolean;
  isComplete: boolean;
}

interface ComposerPrimaryActionsProps {
  compact: boolean;
  pendingAction: PendingActionState | null;
  isRunning: boolean;
  queueMessage?: boolean;
  hasBackgroundWork?: boolean;
  /** Running background subagents; Stop asks before stopping them with the thread. */
  backgroundSubagentCount?: number;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  isConnecting: boolean;
  isPreparingWorktree: boolean;
  hasSendableContent: boolean;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
}

const formatPendingPrimaryActionLabel = (input: {
  isLastQuestion: boolean;
  isResponding: boolean;
  questionIndex: number;
}) => {
  if (input.isResponding) {
    return "Submitting...";
  }
  return input.isLastQuestion
    ? input.questionIndex > 0
      ? "Submit answers"
      : "Submit answer"
    : "Next question";
};

export const ComposerPrimaryActions = memo(function ComposerPrimaryActions({
  compact,
  pendingAction,
  isRunning,
  queueMessage = false,
  hasBackgroundWork = false,
  backgroundSubagentCount = 0,
  showPlanFollowUpPrompt,
  promptHasText,
  isSendBusy,
  isConnecting,
  isPreparingWorktree,
  hasSendableContent,
  onPreviousPendingQuestion,
  onInterrupt,
  onImplementPlanInNewThread,
}: ComposerPrimaryActionsProps) {
  const { requestStop, confirmation } = useConfirmedThreadStop({
    backgroundSubagentCount,
    onInterrupt,
  });
  // Double-Escape mirrors the visible Stop button, but read aloud goes first while it is active.
  const readAloudOwnsEscape = useReadAloudOwnsEscape();
  const stopAnchorRef = useRef<HTMLSpanElement>(null);
  const { hintVisible } = useComposerEscapeStop({
    enabled: !readAloudOwnsEscape && (hasBackgroundWork || (!pendingAction && isRunning)),
    anchorRef: stopAnchorRef,
    onStop: requestStop,
  });
  if (pendingAction) {
    return (
      <div className={cn("flex items-center justify-end", compact ? "gap-1.5" : "gap-2")}>
        {confirmation}
        {hasBackgroundWork ? (
          <span ref={stopAnchorRef} className="relative inline-flex">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={requestStop}
              aria-label="Stop generation and subagents"
            >
              Stop
            </Button>
            <ComposerEscapeStopHint visible={hintVisible} />
          </span>
        ) : null}
        {pendingAction.questionIndex > 0 ? (
          compact ? (
            <Button
              size="icon-sm"
              variant="outline"
              className="rounded-full"
              onClick={onPreviousPendingQuestion}
              disabled={pendingAction.isResponding}
              aria-label="Previous question"
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="rounded-full"
              onClick={onPreviousPendingQuestion}
              disabled={pendingAction.isResponding}
            >
              Previous
            </Button>
          )
        ) : null}
        {/* Narrow footers get an icon with the full label as its accessible name. */}
        <Button
          type="submit"
          size={compact ? "icon-sm" : "sm"}
          className={cn("rounded-full", !compact && "px-4")}
          aria-label={compact ? formatPendingPrimaryActionLabel(pendingAction) : undefined}
          aria-busy={pendingAction.isResponding || undefined}
          disabled={
            pendingAction.isResponding ||
            (pendingAction.isLastQuestion ? !pendingAction.isComplete : !pendingAction.canAdvance)
          }
        >
          {compact ? (
            pendingAction.isLastQuestion ? (
              <ArrowUpIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )
          ) : (
            formatPendingPrimaryActionLabel(pendingAction)
          )}
        </Button>
      </div>
    );
  }

  // Same round primary button as send; the traffic-jam glyph signals the message will queue.
  const queueAction = queueMessage ? (
    <button
      type="submit"
      className="flex h-9 w-9 enabled:cursor-pointer items-center justify-center rounded-full bg-primary/90 text-primary-foreground transition-all duration-150 hover:bg-primary hover:scale-105 disabled:pointer-events-none disabled:opacity-30 disabled:hover:scale-100 sm:h-8 sm:w-8"
      disabled={isConnecting || !hasSendableContent}
      aria-label="Queue message"
    >
      <HugeiconsIcon icon={TrafficJam01Icon} className="size-4" aria-hidden="true" />
    </button>
  ) : null;
  // Background subagents alone do not queue: Send stays next to Stop while the root is idle.
  const idleAction = (
    <ComposerIdlePrimaryAction
      compact={compact}
      showPlanFollowUpPrompt={showPlanFollowUpPrompt}
      promptHasText={promptHasText}
      isSendBusy={isSendBusy}
      isConnecting={isConnecting}
      isPreparingWorktree={isPreparingWorktree}
      hasSendableContent={hasSendableContent}
      onImplementPlanInNewThread={onImplementPlanInNewThread}
    />
  );
  if (isRunning || hasBackgroundWork) {
    return (
      <>
        {confirmation}
        <span ref={stopAnchorRef} className="relative inline-flex">
          <button
            type="button"
            className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-rose-500/90 text-white transition-all duration-150 hover:bg-rose-500 hover:scale-105 sm:h-8 sm:w-8"
            onClick={requestStop}
            aria-label={hasBackgroundWork ? "Stop generation and subagents" : "Stop generation"}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <rect x="2" y="2" width="8" height="8" rx="1.5" />
            </svg>
          </button>
          <ComposerEscapeStopHint visible={hintVisible} />
        </span>
        {queueAction ?? (isRunning ? null : idleAction)}
      </>
    );
  }

  return queueAction ?? idleAction;
});

function ComposerIdlePrimaryAction({
  compact,
  showPlanFollowUpPrompt,
  promptHasText,
  isSendBusy,
  isConnecting,
  isPreparingWorktree,
  hasSendableContent,
  onImplementPlanInNewThread,
}: Pick<
  ComposerPrimaryActionsProps,
  | "compact"
  | "showPlanFollowUpPrompt"
  | "promptHasText"
  | "isSendBusy"
  | "isConnecting"
  | "isPreparingWorktree"
  | "hasSendableContent"
  | "onImplementPlanInNewThread"
>) {
  if (showPlanFollowUpPrompt) {
    if (promptHasText) {
      return (
        <Button
          type="submit"
          size="sm"
          className={cn("rounded-full", compact ? "h-9 px-3 sm:h-8" : "h-9 px-4 sm:h-8")}
          disabled={isSendBusy || isConnecting}
        >
          {isConnecting || isSendBusy ? "Sending..." : "Refine"}
        </Button>
      );
    }

    return (
      <div data-chat-composer-implement-actions="true" className="flex items-center justify-end">
        <Button
          type="submit"
          size="sm"
          className="h-9 rounded-l-full rounded-r-none px-4 sm:h-8"
          disabled={isSendBusy || isConnecting}
        >
          {isConnecting || isSendBusy ? "Sending..." : "Implement"}
        </Button>
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="sm"
                variant="default"
                className="h-9 rounded-l-none rounded-r-full border-l-white/12 px-2 sm:h-8"
                aria-label="Implementation actions"
                disabled={isSendBusy || isConnecting}
              />
            }
          >
            <ChevronDownIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            <MenuItem
              disabled={isSendBusy || isConnecting}
              onClick={() => void onImplementPlanInNewThread()}
            >
              Implement in a new thread
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  }

  return (
    <button
      type="submit"
      className="flex h-9 w-9 enabled:cursor-pointer items-center justify-center rounded-full bg-primary/90 text-primary-foreground transition-all duration-150 hover:bg-primary hover:scale-105 disabled:pointer-events-none disabled:opacity-30 disabled:hover:scale-100 sm:h-8 sm:w-8"
      disabled={isSendBusy || isConnecting || !hasSendableContent}
      aria-label={
        isConnecting
          ? "Connecting"
          : isPreparingWorktree
            ? "Preparing worktree"
            : isSendBusy
              ? "Sending"
              : "Send message"
      }
    >
      {isConnecting || isSendBusy ? (
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          className="animate-spin"
          aria-hidden="true"
        >
          <circle
            cx="7"
            cy="7"
            r="5.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray="20 12"
          />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path
            d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}
