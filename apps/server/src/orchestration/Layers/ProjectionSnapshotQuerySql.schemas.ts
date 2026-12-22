import {
  ChatAttachment,
  IsoDateTime,
  MessageId,
  HistoricalModelSelection,
  NonNegativeInt,
  OrchestrationCheckpointFile,
  OrchestrationMessageReply,
  OrchestrationProposedPlanId,
  OrchestrationQueuedPrompt,
  OrchestrationPendingInterruptFlushIntent,
  OrchestrationTurnControlOperation,
  ParentThreadReference,
  ProjectId,
  ProjectScript,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { MessageOriginSegment } from "@bigbud/contracts/orchestration/orchestration.messageOrigin.ts";
import { ThreadForkOrigin } from "@bigbud/contracts/orchestration/orchestration.fork.ts";
import { OrchestrationPendingTurnStart } from "@bigbud/contracts/orchestration/orchestration.thread.ts";
import { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import { ThreadRecovery } from "@bigbud/contracts/orchestration/orchestration.recovery.ts";
import { ThreadOrganization } from "@bigbud/contracts/orchestration/orchestration.organization.ts";
import { TurnTerminalOutcome } from "@bigbud/contracts/orchestration/orchestration.turnSettled.ts";
import { Schema, Struct } from "effect";

import { ProjectionCheckpoint } from "../../persistence/Services/ProjectionCheckpoints.ts";
import { ProjectionProject } from "../../persistence/Services/ProjectionProjects.ts";
import { ProjectionState } from "../../persistence/Services/ProjectionState.ts";
import { ProjectionThreadActivity } from "../../persistence/Services/ProjectionThreadActivities.ts";
import { ProjectionThreadTask } from "../../persistence/Services/ProjectionThreadTasks.ts";
import { ProjectionThreadMessage } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { ProjectionThreadProposedPlan } from "../../persistence/Services/ProjectionThreadProposedPlans.ts";
import { ProjectionThreadSession } from "../../persistence/Services/ProjectionThreadSessions.ts";
import { ProjectionThread } from "../../persistence/Services/ProjectionThreads.ts";

export const ProjectionProjectDbRowSchema = ProjectionProject.mapFields(
  Struct.assign({
    defaultModelSelection: Schema.NullOr(Schema.fromJsonString(HistoricalModelSelection)),
    scripts: Schema.fromJsonString(Schema.Array(ProjectScript)),
  }),
);

export const ProjectionThreadMessageDbRowSchema = ProjectionThreadMessage.mapFields(
  Struct.assign({
    isStreaming: Schema.Number,
    attachments: Schema.NullOr(Schema.fromJsonString(Schema.Array(ChatAttachment))),
    replyTo: Schema.NullOr(Schema.fromJsonString(OrchestrationMessageReply)),
    originSegments: Schema.NullOr(Schema.fromJsonString(Schema.Array(MessageOriginSegment))),
  }),
);

export const ProjectionThreadProposedPlanDbRowSchema = ProjectionThreadProposedPlan;

export const ProjectionThreadDbRowSchema = ProjectionThread.mapFields(
  Struct.assign({
    modelSelection: Schema.fromJsonString(HistoricalModelSelection),
    parentThread: Schema.NullOr(Schema.fromJsonString(ParentThreadReference)),
    // Optional: only the snapshot and operational thread queries select fork lineage.
    forkOrigin: Schema.optional(Schema.NullOr(Schema.fromJsonString(ThreadForkOrigin))),
    queuedPrompts: Schema.fromJsonString(Schema.Array(OrchestrationQueuedPrompt)),
    pendingInterruptFlushIntent: Schema.NullOr(
      Schema.fromJsonString(OrchestrationPendingInterruptFlushIntent),
    ),
    pendingTurnControlOperation: Schema.NullOr(
      Schema.fromJsonString(OrchestrationTurnControlOperation),
    ),
    queueHold: Schema.Number,
    pendingTurnStart: Schema.NullOr(Schema.fromJsonString(OrchestrationPendingTurnStart)),
    // Migration 138; optional so a query that does not select it still decodes.
    recovery: Schema.optional(Schema.NullOr(Schema.fromJsonString(ThreadRecovery))),
    // Migration 141; optional so a query that does not select it still decodes.
    organization: Schema.optional(Schema.fromJsonString(ThreadOrganization)),
    // Migration 213; optional so a query that does not select it still decodes.
    pendingSelection: Schema.optional(Schema.NullOr(Schema.fromJsonString(ProviderModeSelection))),
    providerModeSelection: Schema.optional(
      Schema.NullOr(Schema.fromJsonString(ProviderModeSelection)),
    ),
    // Migration 215; optional so a query that does not select it still decodes.
    accessFollowsParent: Schema.optional(Schema.Number),
  }),
);

export const ProjectionThreadActivityDbRowSchema = ProjectionThreadActivity.mapFields(
  Struct.assign({
    payload: Schema.fromJsonString(Schema.Unknown),
    sequence: Schema.NullOr(NonNegativeInt),
  }),
);

export const ProjectionThreadTaskDbRowSchema = ProjectionThreadTask.mapFields(
  Struct.assign({
    task: Schema.fromJsonString(ProjectionThreadTask.fields.task),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  }),
);

export const ProjectionThreadSessionDbRowSchema = ProjectionThreadSession.mapFields(
  Struct.assign({ retainedFamily: Schema.Number }),
);

export const ProjectionCheckpointDbRowSchema = ProjectionCheckpoint.mapFields(
  Struct.assign({
    files: Schema.fromJsonString(Schema.Array(OrchestrationCheckpointFile)),
  }),
);

export const ProjectionLatestTurnDbRowSchema = Schema.Struct({
  threadId: ProjectionThread.fields.threadId,
  turnId: TurnId,
  terminalOutcome: Schema.NullOr(TurnTerminalOutcome),
  state: Schema.String,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlanThreadId: Schema.NullOr(ThreadId),
  sourceProposedPlanId: Schema.NullOr(OrchestrationProposedPlanId),
});

export const ProjectionStateDbRowSchema = ProjectionState;

export const ProjectionCountsRowSchema = Schema.Struct({
  projectCount: Schema.Number,
  threadCount: Schema.Number,
});

export const WorkspaceRootLookupInput = Schema.Struct({
  workspaceRoot: Schema.String,
});

export const ProjectIdLookupInput = Schema.Struct({
  projectId: ProjectId,
});

export const ThreadIdLookupInput = Schema.Struct({
  threadId: ThreadId,
});

export const ProjectionProjectLookupRowSchema = ProjectionProjectDbRowSchema;

export const ProjectionThreadIdLookupRowSchema = Schema.Struct({
  threadId: ThreadId,
});

export const ProjectionThreadCheckpointContextThreadRowSchema = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  executionTargetId: ProjectionThread.fields.executionTargetId,
  workspaceRoot: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
});

export const ProjectionThreadWatchDbRowSchema = Schema.Struct({
  watcherThreadId: ThreadId,
  watchedThreadId: ThreadId,
  watchedThreadTitle: ProjectionThread.fields.title,
});
