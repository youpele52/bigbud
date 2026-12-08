import {
  ThreadQueuedPromptClaimCommand,
  ThreadRecoveredPromptCommand,
} from "./orchestration.commands.client.queueRecovery";
import { Schema } from "effect";
import {
  ApprovalRequestId,
  CommandId,
  ExecutionTargetId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "../core/baseSchemas";
import { ChatAttachment, UploadChatAttachment } from "./orchestration.attachments";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  ModelSelection,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
} from "./orchestration.provider";
import { ProjectScript } from "./orchestration.project";
import { ProjectReconfigureCommand } from "./orchestration.commands.client.projectReconfigure";
import { ElevatorSummary, SourceProposedPlanReference } from "./orchestration.thread";
import { ThreadTurnStartBootstrap } from "./orchestration.commands.client.bootstrap";
import * as MessageOrigin from "./orchestration.messageOrigin";
import { ThreadForkCommand } from "./orchestration.fork";
import { NextTurnWorkspace } from "../workspace/nextTurnWorkspace";
import { ThreadCreateCommand } from "./orchestration.commands.client.threadCreate";
import { ThreadDelegationModelChoicePickCommand } from "./orchestration.delegationModelChoice";
import {
  ClientThreadMessageSubmitCommand,
  ThreadMessageSubmitCommand,
} from "./orchestration.commands.client.messageSubmit";
import { ThreadRecoveryResolveCommand } from "./orchestration.recovery";
import {
  ThreadOrganizationMoveCommand,
  ThreadOrganizationSnoozeCommand,
} from "./orchestration.organization";

export const ProjectCreateCommand = Schema.Struct({
  type: Schema.Literal("project.create"),
  commandId: CommandId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  workspaceRoot: Schema.NullOr(TrimmedNonEmptyString).pipe(Schema.withDecodingDefault(() => null)),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  createdAt: IsoDateTime,
});

const ProjectMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("project.meta.update"),
  commandId: CommandId,
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  workspaceRoot: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
});

const ProjectDeleteCommand = Schema.Struct({
  type: Schema.Literal("project.delete"),
  commandId: CommandId,
  projectId: ProjectId,
});

const ThreadDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.delete"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadArchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.archive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnarchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.unarchive"),
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadPinCommand = Schema.Struct({
  type: Schema.Literal("thread.pin"),
  commandId: CommandId,
  threadId: ThreadId,
});

export const ThreadUnpinCommand = Schema.Struct({
  type: Schema.Literal("thread.unpin"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.meta.update"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  elevatorSummary: Schema.optional(ElevatorSummary),
  elevatorSummaryMessageCount: Schema.optional(NonNegativeInt),
  providerRuntimeExecutionTargetId: Schema.optional(ExecutionTargetId),
  workspaceExecutionTargetId: Schema.optional(ExecutionTargetId),
  executionTargetId: Schema.optional(ExecutionTargetId),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});

const ThreadRuntimeModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.runtime-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  createdAt: IsoDateTime,
});

const ThreadInteractionModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.interaction-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

export const ThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
    replyToMessageId: Schema.optional(MessageId),
    originSegments: Schema.optional(Schema.Array(MessageOrigin.MessageOriginSegment)),
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(() => DEFAULT_RUNTIME_MODE)),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(() => DEFAULT_PROVIDER_INTERACTION_MODE),
  ),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  /** Captured desired next-turn workspace; server revalidates it before runtime dispatch. */
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  createdAt: IsoDateTime,
});

export const ThreadQueuedPromptRemoveCommand = Schema.Struct({
  type: Schema.Literal("thread.queued-prompt.remove"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  createdAt: IsoDateTime,
});

export const ThreadQueuedPromptFlushCommand = Schema.Struct({
  type: Schema.Literal("thread.queued-prompt.flush"),
  commandId: CommandId,
  threadId: ThreadId,
  messageIds: Schema.Array(MessageId),
  messageId: MessageId,
  /** Captured incarnation fences redelivery under a reused message ID. */
  promptVersions: Schema.optional(
    Schema.Array(
      Schema.Struct({ id: MessageId, createdAt: IsoDateTime, alreadySent: Schema.Boolean }),
    ),
  ),
  expectedTurnId: Schema.optional(Schema.NullOr(TurnId)),
  expectedSessionEpoch: Schema.optional(NonNegativeInt),
  releaseSettings: Schema.optional(
    Schema.Struct({
      modelSelection: Schema.optional(ModelSelection),
      runtimeMode: RuntimeMode,
      interactionMode: ProviderInteractionMode,
    }),
  ),
  acknowledged: Schema.optional(Schema.Boolean),
  /** The user's "Send now": releases a held queue (`queueHold`). The server never sets it. */
  userRelease: Schema.optional(Schema.Boolean),
  consumeOnly: Schema.optional(Schema.Boolean),
  controlOperationId: Schema.optional(CommandId),
  createdAt: IsoDateTime,
});

export const ThreadShellRunCommand = Schema.Struct({
  type: Schema.Literal("thread.shell.run"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
  }),
  shellCommand: Schema.String,
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  createdAt: IsoDateTime,
});

const ClientThreadTurnStartCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.start"),
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(UploadChatAttachment),
    replyToMessageId: Schema.optional(MessageId),
    originSegments: Schema.optional(Schema.Array(MessageOrigin.ClientOrchestraAssignmentOrigin)),
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

const ClientThreadShellRunCommand = Schema.Struct({
  type: Schema.Literal("thread.shell.run"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(UploadChatAttachment),
  }),
  shellCommand: Schema.String,
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  createdAt: IsoDateTime,
});

const ThreadTurnInterruptCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.interrupt"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  queuedPromptIdsAfterSettlement: Schema.optional(Schema.Array(MessageId)),
  sessionEpoch: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

const ThreadTurnSteerCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.steer"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  queuedPromptIds: Schema.Array(MessageId),
  sessionEpoch: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

const ThreadApprovalRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.approval.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.user-input.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

const ThreadCheckpointRevertCommand = Schema.Struct({
  type: Schema.Literal("thread.checkpoint.revert"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadPathCheckpointCaptureCommand = Schema.Struct({
  type: Schema.Literal("thread.path-checkpoint.capture"),
  commandId: CommandId,
  threadId: ThreadId,
  path: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

const ThreadPathCheckpointRestoreCommand = Schema.Struct({
  type: Schema.Literal("thread.path-checkpoint.restore"),
  commandId: CommandId,
  threadId: ThreadId,
  path: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

const ThreadSessionStopCommand = Schema.Struct({
  type: Schema.Literal("thread.session.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  sessionEpoch: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});

export const DispatchableClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectReconfigureCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadForkCommand,
  ThreadDelegationModelChoicePickCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadPinCommand,
  ThreadUnpinCommand,
  ThreadMetaUpdateCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ThreadTurnStartCommand,
  ThreadMessageSubmitCommand,
  ThreadQueuedPromptRemoveCommand,
  ThreadQueuedPromptClaimCommand,
  ThreadRecoveredPromptCommand,
  ThreadQueuedPromptFlushCommand,
  ThreadShellRunCommand,
  ThreadTurnInterruptCommand,
  ThreadTurnSteerCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadPathCheckpointCaptureCommand,
  ThreadPathCheckpointRestoreCommand,
  ThreadSessionStopCommand,
  ThreadRecoveryResolveCommand,
  ThreadOrganizationMoveCommand,
  ThreadOrganizationSnoozeCommand,
]);
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommand.Type;

export const ClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectReconfigureCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadForkCommand,
  ThreadDelegationModelChoicePickCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadPinCommand,
  ThreadUnpinCommand,
  ThreadMetaUpdateCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ClientThreadTurnStartCommand,
  ClientThreadMessageSubmitCommand,
  ThreadQueuedPromptRemoveCommand,
  ThreadQueuedPromptClaimCommand,
  ThreadRecoveredPromptCommand,
  ThreadQueuedPromptFlushCommand,
  ClientThreadShellRunCommand,
  ThreadTurnInterruptCommand,
  ThreadTurnSteerCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadPathCheckpointCaptureCommand,
  ThreadPathCheckpointRestoreCommand,
  ThreadSessionStopCommand,
  ThreadRecoveryResolveCommand,
  ThreadOrganizationMoveCommand,
  ThreadOrganizationSnoozeCommand,
]);
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommand.Type;
