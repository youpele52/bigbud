import { Schema } from "effect";
import {
  ClaudeModelOptions,
  CliProxyModelOptions,
  CodexModelOptions,
  CopilotModelOptions,
  CursorModelOptions,
  AntigravityModelOptions,
  DevinModelOptions,
  MuseModelOptions,
  OpencodeModelOptions,
  OpencodeV2ModelOptions,
  OhMyPiModelOptions,
  PiModelOptions,
} from "../core/model";
import { CommandId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { DEFAULT_PROVIDER_KIND, PROVIDER_KINDS } from "../constants/provider.constant";
import {
  DEFAULT_RUNTIME_MODE,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  RUNTIME_MODES,
  PROVIDER_INTERACTION_MODES,
  PROVIDER_APPROVAL_POLICIES,
  PROVIDER_SANDBOX_MODES,
} from "../constants/runtime.constant";
import { ORCHESTRATION_WS_METHODS } from "../constants/websocket.constant";

export {
  ORCHESTRATION_WS_METHODS,
  DEFAULT_PROVIDER_KIND,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  PROVIDER_KINDS,
};

export const ProviderKind = Schema.Literals(PROVIDER_KINDS);
export type ProviderKind = typeof ProviderKind.Type;

/** Current registry-backed provider names used for routing. */
export const RoutableProviderKind = ProviderKind;
export type RoutableProviderKind = ProviderKind;
export const ProviderApprovalPolicy = Schema.Literals(PROVIDER_APPROVAL_POLICIES);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;
export const ProviderSandboxMode = Schema.Literals(PROVIDER_SANDBOX_MODES);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;

export const CodexModelSelection = Schema.Struct({
  provider: Schema.Literal("codex"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(CodexModelOptions),
});
export type CodexModelSelection = typeof CodexModelSelection.Type;

export const ClaudeModelSelection = Schema.Struct({
  provider: Schema.Literal("claudeAgent"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ClaudeModelOptions),
});
export type ClaudeModelSelection = typeof ClaudeModelSelection.Type;

export const CliProxyModelSelection = Schema.Struct({
  provider: Schema.Literal("cliProxy"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(CliProxyModelOptions),
});
export type CliProxyModelSelection = typeof CliProxyModelSelection.Type;

export const CopilotModelSelection = Schema.Struct({
  provider: Schema.Literal("copilot"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(CopilotModelOptions),
});
export type CopilotModelSelection = typeof CopilotModelSelection.Type;

export const OpencodeModelSelection = Schema.Struct({
  provider: Schema.Literal("opencode"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(OpencodeModelOptions),
  /** Sub-provider ID for routing (e.g. "openrouter", "google"). Resolved at model enumeration time and sent back to the adapter. */
  subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
});
export type OpencodeModelSelection = typeof OpencodeModelSelection.Type;

export const OpencodeV2ModelSelection = Schema.Struct({
  provider: Schema.Literal("opencodeV2"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(OpencodeV2ModelOptions),
  subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
});
export type OpencodeV2ModelSelection = typeof OpencodeV2ModelSelection.Type;

export const PiModelSelection = Schema.Struct({
  provider: Schema.Literal("pi"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(PiModelOptions),
  /** Upstream Pi provider ID for routing (e.g. "anthropic", "openai"). */
  subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PiModelSelection = typeof PiModelSelection.Type;

export const OhMyPiModelSelection = Schema.Struct({
  ...PiModelSelection.fields,
  provider: Schema.Literal("ohMyPi"),
  options: Schema.optionalKey(OhMyPiModelOptions),
});
export type OhMyPiModelSelection = typeof OhMyPiModelSelection.Type;

export const CursorModelSelection = Schema.Struct({
  provider: Schema.Literal("cursor"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(CursorModelOptions),
});
export type CursorModelSelection = typeof CursorModelSelection.Type;

export const DevinModelSelection = Schema.Struct({
  provider: Schema.Literal("devin"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(DevinModelOptions),
});
export type DevinModelSelection = typeof DevinModelSelection.Type;

export const MuseModelSelection = Schema.Struct({
  provider: Schema.Literal("muse"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(MuseModelOptions),
  /** Native MSP catalog provider ID (qualified rows carry "meta"); preserved for routing. */
  subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MuseModelSelection = typeof MuseModelSelection.Type;

export const AntigravityModelSelection = Schema.Struct({
  provider: Schema.Literal("antigravity"),
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(AntigravityModelOptions),
});
export type AntigravityModelSelection = typeof AntigravityModelSelection.Type;

export const ModelSelection = Schema.Union([
  CodexModelSelection,
  ClaudeModelSelection,
  CliProxyModelSelection,
  CopilotModelSelection,
  OpencodeModelSelection,
  OpencodeV2ModelSelection,
  PiModelSelection,
  OhMyPiModelSelection,
  CursorModelSelection,
  DevinModelSelection,
  MuseModelSelection,
  AntigravityModelSelection,
]);
export type ModelSelection = typeof ModelSelection.Type;

/** Current registry-backed selection accepted by routing APIs. */
export const RoutableModelSelection = ModelSelection;
export type RoutableModelSelection = ModelSelection;

/**
 * Lossless representation used when reading persisted state and legacy events.
 * Unlike ModelSelection, the provider name is open-ended so removing a
 * provider from the current registry cannot make old state undecodable.
 */
export const PersistedModelSelection = Schema.Struct({
  provider: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  options: Schema.optional(Schema.Unknown),
  subProviderID: Schema.optional(TrimmedNonEmptyString),
});
export type PersistedModelSelection = typeof PersistedModelSelection.Type;

/** Stored identities include retired KiloCode without admitting it to live routing. */
export const HistoricalModelSelection = Schema.Union([
  ModelSelection,
  Schema.Struct({
    provider: Schema.Literal("kilocode"),
    model: TrimmedNonEmptyString,
    options: Schema.optionalKey(Schema.Unknown),
    subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type HistoricalModelSelection = typeof HistoricalModelSelection.Type;

export const RuntimeMode = Schema.Literals(RUNTIME_MODES);
export type RuntimeMode = typeof RuntimeMode.Type;
export const ProviderInteractionMode = Schema.Literals(PROVIDER_INTERACTION_MODES);
export type ProviderInteractionMode = typeof ProviderInteractionMode.Type;
export const ProviderRequestKind = Schema.Literals(["command", "file-read", "file-change"]);
export type ProviderRequestKind = typeof ProviderRequestKind.Type;
export const AssistantDeliveryMode = Schema.Literals(["buffered", "streaming"]);
export type AssistantDeliveryMode = typeof AssistantDeliveryMode.Type;
export const ProviderApprovalDecision = Schema.Literals([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);
export type ProviderApprovalDecision = typeof ProviderApprovalDecision.Type;
export const ProviderUserInputAnswers = Schema.Record(Schema.String, Schema.Unknown);
export type ProviderUserInputAnswers = typeof ProviderUserInputAnswers.Type;

export const PROVIDER_SEND_TURN_MAX_ATTACHMENTS = 8;
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 10 * 1024 * 1024;

// Correlation id is command id by design in this model.
export const CorrelationId = CommandId;
export type CorrelationId = typeof CorrelationId.Type;

export const OrchestrationAggregateKind = Schema.Literals(["project", "thread"]);
export type OrchestrationAggregateKind = typeof OrchestrationAggregateKind.Type;
