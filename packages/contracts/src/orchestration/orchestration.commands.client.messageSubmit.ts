import { ProviderModeSelection } from "./orchestration.providerModes";
import { Effect, Schema } from "effect";

import {
  CommandId,
  IsoDateTime,
  MessageId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "../core/baseSchemas";
import { ChatAttachment, UploadChatAttachment } from "./orchestration.attachments";
import { ModelSelection, ProviderInteractionMode, RuntimeMode } from "./orchestration.provider";
import { SourceProposedPlanReference } from "./orchestration.thread";
import { ThreadTurnStartBootstrap } from "./orchestration.commands.client.bootstrap";
import { PendingInteractionGate } from "./orchestration.pendingInteractionGate";
import { MessageOriginSegment } from "./orchestration.messageOrigin";
import { NextTurnWorkspace } from "../workspace/nextTurnWorkspace";

/** Server-side form with normalized attachments. */
export const ThreadMessageSubmitCommand = Schema.Struct({
  type: Schema.Literal("thread.message.submit"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    text: TrimmedString,
    /** Optional for backwards-compatible agent-to-agent submissions. */
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    replyToMessageId: Schema.optional(MessageId),
  }).check(
    Schema.makeFilter(
      (message) => message.text.length > 0 || (message.attachments?.length ?? 0) > 0,
      { identifier: "MessageSubmissionContent" },
    ),
  ),
  /** Explicit execution settings are retained with supported queued submissions. */
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  providerModeSelection: Schema.optional(ProviderModeSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  /** Server-trusted provenance. The client command schema intentionally omits this field. */
  originSegments: Schema.optional(Schema.Array(MessageOriginSegment)),
  /**
   * Server-only: re-queue a user message that is already in the transcript after the provider
   * refused it as busy. The client command schema intentionally omits this field.
   */
  redeliverSentMessage: Schema.optional(Schema.Boolean),
  /** Server-only fence: a superseded request cannot park behind a different turn. */
  expectedStartSequence: Schema.optional(Schema.Int),
  /** Server-only; never accepted on the client submission schema. */
  pendingInteractionGate: Schema.optional(PendingInteractionGate),
  delivery: Schema.Literals(["auto", "queue"]).pipe(
    Schema.withDecodingDefault(Effect.sync(() => "auto" as const)),
  ),
  createdAt: IsoDateTime,
});

/** Client form; Normalizer converts upload attachments to ChatAttachment. */
export const ClientThreadMessageSubmitCommand = Schema.Struct({
  type: Schema.Literal("thread.message.submit"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    text: TrimmedString,
    attachments: Schema.optional(Schema.Array(UploadChatAttachment)),
    replyToMessageId: Schema.optional(MessageId),
  }).check(
    Schema.makeFilter(
      (message) => message.text.length > 0 || (message.attachments?.length ?? 0) > 0,
      { identifier: "MessageSubmissionContent" },
    ),
  ),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  providerModeSelection: Schema.optional(ProviderModeSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  bootstrapSourceThreadId: Schema.optional(ThreadId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  nextTurnWorkspace: Schema.optional(NextTurnWorkspace),
  delivery: Schema.Literals(["auto", "queue"]).pipe(
    Schema.withDecodingDefault(Effect.sync(() => "auto" as const)),
  ),
  createdAt: IsoDateTime,
});
