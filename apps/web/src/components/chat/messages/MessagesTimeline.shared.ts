import {
  type ExecutionTargetId,
  type MessageId,
  type OrchestrationTask,
  type ProviderKind,
  type ThreadId,
  type TurnId,
} from "@bigbud/contracts";
import { type TimestampFormat } from "@bigbud/contracts/settings";
import type { OrchestrationThreadActivity } from "@bigbud/contracts/orchestration/orchestration.thread.ts";

import { type deriveTimelineEntries } from "../../../logic/session";
import { type ChatReaderPosition } from "../scroller/chatScroll.constants";
import { type ExpandedImagePreview } from "../common/ExpandedImagePreview";
import { type TurnDiffSummary } from "../../../models/types";
import { type MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { MarkdownAnchorClick } from "../../common/BaseMarkdown";
import type {
  ActivityAccordionOpenById,
  SetActivityAccordionOpen,
} from "../common/ActivityAccordion.state";

export const MIN_ALWAYS_UNVIRTUALIZED_TAIL_ROWS = 8;
export const RECENT_COMPLETED_TURNS_TO_KEEP_MOUNTED = 2;

export interface MessagesTimelineProps {
  emptyChatGreeting?: string | null;
  shimmerEmptyChat?: boolean;
  isWorking: boolean;
  activeTurnInProgress: boolean;
  activeTurnStartedAt: string | null;
  scrollContainer: HTMLDivElement | null;
  timelineEntries: ReturnType<typeof deriveTimelineEntries>;
  maintenanceActivities?: ReadonlyArray<OrchestrationThreadActivity>;
  historicalAgents?: ReadonlyArray<OrchestrationTask>;
  completionDividerBeforeEntryId: string | null;
  completionSummary: string | null;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  nowIso: string;
  expandedWorkGroups: Record<string, boolean>;
  onToggleWorkGroup: (groupId: string) => void;
  /** Persisted timeline accordion open state; see `MessagesTimeline.accordion.ts`. */
  activityAccordionOpenById: ActivityAccordionOpenById;
  onSetActivityAccordionOpen: SetActivityAccordionOpen;
  changedFilesExpandedByTurnId: Record<string, boolean>;
  onSetChangedFilesExpanded: (turnId: TurnId, expanded: boolean) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  onRevertUserMessage: (messageId: MessageId) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  markdownCwd: string | undefined;
  preferredProvider?: ProviderKind | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  onMarkdownAnchorClick?: ((input: MarkdownAnchorClick) => void) | undefined;
  workspaceExecutionTargetId?: ExecutionTargetId | undefined;
  focusMessageId?: MessageId | null;
  onReplyToMessage?: (messageId: MessageId) => void;
  onOpenReplySource?: (messageId: MessageId) => void;
  onBranchThread?: (messageId: MessageId) => void;
  onReaderPositionChange?: (position: ChatReaderPosition) => void;
  /** Server thread rendered: older 15-message pages and truncated message text load through it. */
  serverThreadId?: ThreadId | null;
  onVirtualizerSnapshot?: (snapshot: {
    totalSize: number;
    measurements: ReadonlyArray<{
      id: string;
      kind: MessagesTimelineRow["kind"];
      index: number;
      size: number;
      start: number;
      end: number;
    }>;
  }) => void;
}

export interface MessagesTimelineRowContentProps {
  row: MessagesTimelineRow;
  expandedWorkGroups: Record<string, boolean>;
  onToggleWorkGroup: (groupId: string) => void;
  /** Persisted timeline accordion open state; see `MessagesTimeline.accordion.ts`. */
  activityAccordionOpenById: ActivityAccordionOpenById;
  onSetActivityAccordionOpen: SetActivityAccordionOpen;
  completionSummary: string | null;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  changedFilesExpandedByTurnId: Record<string, boolean>;
  onSetChangedFilesExpanded: (turnId: TurnId, expanded: boolean) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  onRevertUserMessage: (messageId: MessageId) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  markdownCwd: string | undefined;
  preferredProvider?: ProviderKind | undefined;
  resolvedTheme: "light" | "dark";
  nowIso: string;
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  onMarkdownAnchorClick?: ((input: MarkdownAnchorClick) => void) | undefined;
  workspaceExecutionTargetId?: ExecutionTargetId | undefined;
  isWorking: boolean;
  onTimelineImageLoad: () => void;
  focusedMessageId: MessageId | null;
  onReplyToMessage: (messageId: MessageId) => void;
  onOpenReplySource: (messageId: MessageId) => void;
  onBranchThread?: (messageId: MessageId) => void;
}
