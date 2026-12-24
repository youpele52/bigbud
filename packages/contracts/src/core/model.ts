import { Schema } from "effect";
import { TrimmedNonEmptyString } from "./baseSchemas";
import {
  CODEX_REASONING_EFFORT_OPTIONS,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  MODEL_SLUG_ALIASES_BY_PROVIDER,
} from "../constants/model.constant";
import { PROVIDER_DISPLAY_NAMES } from "../constants/provider.constant";

export {
  CODEX_REASONING_EFFORT_OPTIONS,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  MODEL_SLUG_ALIASES_BY_PROVIDER,
  PROVIDER_DISPLAY_NAMES,
};

export const CodexReasoningEffort = TrimmedNonEmptyString;
export type CodexReasoningEffort = typeof CodexReasoningEffort.Type;
export type ClaudeCodeEffort = string;
export type ProviderReasoningEffort = CodexReasoningEffort | ClaudeCodeEffort;

export const CodexModelOptions = Schema.Struct({
  reasoningEffort: Schema.optional(CodexReasoningEffort),
  fastMode: Schema.optional(Schema.Boolean),
});
export type CodexModelOptions = typeof CodexModelOptions.Type;

export const ClaudeModelOptions = Schema.Struct({
  thinking: Schema.optional(Schema.Boolean),
  effort: Schema.optional(TrimmedNonEmptyString),
  ultracode: Schema.optional(Schema.Boolean),
  fastMode: Schema.optional(Schema.Boolean),
  contextWindow: Schema.optional(Schema.String),
});
export type ClaudeModelOptions = typeof ClaudeModelOptions.Type;

export const CliProxyModelOptions = Schema.Struct({
  effort: Schema.optional(TrimmedNonEmptyString),
});
export type CliProxyModelOptions = typeof CliProxyModelOptions.Type;

export const CopilotModelOptions = Schema.Struct({
  reasoningEffort: Schema.optional(Schema.Literals(CODEX_REASONING_EFFORT_OPTIONS)),
});
export type CopilotModelOptions = typeof CopilotModelOptions.Type;

export const OpencodeModelOptions = Schema.Struct({
  reasoningEffort: Schema.optional(TrimmedNonEmptyString),
});
export type OpencodeModelOptions = typeof OpencodeModelOptions.Type;

export const OpencodeV2ModelOptions = Schema.Struct({
  variant: Schema.optional(TrimmedNonEmptyString),
});
export type OpencodeV2ModelOptions = typeof OpencodeV2ModelOptions.Type;

export const PI_THINKING_LEVEL_OPTIONS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVEL_OPTIONS)[number];

export const PiModelOptions = Schema.Struct({
  thinkingLevel: Schema.optional(Schema.Literals(PI_THINKING_LEVEL_OPTIONS)),
});
export type PiModelOptions = typeof PiModelOptions.Type;

export const OH_MY_PI_THINKING_LEVEL_OPTIONS = [...PI_THINKING_LEVEL_OPTIONS, "max"] as const;
export type OhMyPiThinkingLevel = (typeof OH_MY_PI_THINKING_LEVEL_OPTIONS)[number];
export const OhMyPiModelOptions = Schema.Struct({
  thinkingLevel: Schema.optional(Schema.Literals(OH_MY_PI_THINKING_LEVEL_OPTIONS)),
});
export type OhMyPiModelOptions = typeof OhMyPiModelOptions.Type;

export const CursorModelOptions = Schema.Struct({
  reasoning: Schema.optional(TrimmedNonEmptyString),
  contextWindow: Schema.optional(Schema.String),
  fastMode: Schema.optional(Schema.Boolean),
  thinking: Schema.optional(Schema.Boolean),
});
export type CursorModelOptions = typeof CursorModelOptions.Type;

export const DevinModelOptions = Schema.Struct({
  reasoning: Schema.optional(TrimmedNonEmptyString),
  contextWindow: Schema.optional(Schema.String),
  fastMode: Schema.optional(Schema.Boolean),
  thinking: Schema.optional(Schema.Boolean),
});
export type DevinModelOptions = typeof DevinModelOptions.Type;

export const MuseModelOptions = Schema.Struct({
  reasoningEffort: Schema.optional(TrimmedNonEmptyString),
});
export type MuseModelOptions = typeof MuseModelOptions.Type;

export const AntigravityModelOptions = Schema.Struct({
  reasoning: Schema.optional(TrimmedNonEmptyString),
});
export type AntigravityModelOptions = typeof AntigravityModelOptions.Type;

export const ProviderModelOptions = Schema.Struct({
  antigravity: Schema.optional(AntigravityModelOptions),
  codex: Schema.optional(CodexModelOptions),
  claudeAgent: Schema.optional(ClaudeModelOptions),
  cliProxy: Schema.optional(CliProxyModelOptions),
  copilot: Schema.optional(CopilotModelOptions),
  opencode: Schema.optional(OpencodeModelOptions),
  opencodeV2: Schema.optional(OpencodeV2ModelOptions),
  pi: Schema.optional(PiModelOptions),
  ohMyPi: Schema.optional(OhMyPiModelOptions),
  cursor: Schema.optional(CursorModelOptions),
  devin: Schema.optional(DevinModelOptions),
  muse: Schema.optional(MuseModelOptions),
});
export type ProviderModelOptions = typeof ProviderModelOptions.Type;

export const EffortOption = Schema.Struct({
  value: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  isDefault: Schema.optional(Schema.Boolean),
});
export type EffortOption = typeof EffortOption.Type;

export const EffortMetadataStatus = Schema.Literals([
  "unknown",
  "seed",
  "verified-supported",
  "verified-unsupported",
]);
export type EffortMetadataStatus = typeof EffortMetadataStatus.Type;

export const EffortMetadataOrigin = Schema.Literals(["unknown", "seed", "live", "cache"]);
export type EffortMetadataOrigin = typeof EffortMetadataOrigin.Type;

export const ContextWindowOption = Schema.Struct({
  value: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  isDefault: Schema.optional(Schema.Boolean),
});
export type ContextWindowOption = typeof ContextWindowOption.Type;

export const ModelCapabilities = Schema.Struct({
  reasoningEffortLevels: Schema.Array(EffortOption),
  workflowModes: Schema.optional(Schema.Array(EffortOption)),
  supportsFastMode: Schema.Boolean,
  supportsThinkingToggle: Schema.Boolean,
  contextWindowOptions: Schema.Array(ContextWindowOption),
  promptInjectedEffortLevels: Schema.Array(TrimmedNonEmptyString),
  effortMetadataStatus: Schema.optional(EffortMetadataStatus),
  effortMetadataOrigin: Schema.optional(EffortMetadataOrigin),
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

export const DEFAULT_MODEL = DEFAULT_MODEL_BY_PROVIDER.codex;
