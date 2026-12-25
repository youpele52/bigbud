import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas";
import { GreetingName } from "./settings.greeting";
import { MomentsMode } from "./settings.moments";
import { TerminalShellSettingsPatch } from "./settings.terminalShell";
import { ComputerUseDeliveryMode } from "./settings.computerUsePolicy";
import { InyosiraIdleSettingsPatchFields } from "./settings.inyosira";
import { TerminalActivitySettingsPatchFields } from "./settings.terminalActivity";
import { TerminalPasteSettingsPatchFields } from "./settings.terminalPaste";
import { TerminalLifecycleSettingsPatchFields } from "./settings.terminalLifecycle";
import { TerminalCommandSuggestionSettingsPatchFields } from "./settings.terminalSuggestions";
import { SearchSettingsPatchFields } from "./settings.search";
import { AgentAccessSettingsPatchFields } from "./settings.agentAccess";
import { OpencodeV2NativeServiceTrust, OpencodeV2PluginConfigRoot } from "./settings.opencodeV2";
import {
  AntigravityModelOptions,
  ClaudeModelOptions,
  CodexModelOptions,
  CopilotModelOptions,
  CursorModelOptions,
  DevinModelOptions,
  MuseModelOptions,
  OpencodeModelOptions,
  OhMyPiModelOptions,
  PiModelOptions,
} from "./model";
import {
  AgentBrowserPreference,
  ClaudeSubagentCap,
  ComputerUseActionTimeoutMs,
  ComputerUseCheckInIntervalMs,
  DelegatedThreadModelChoice,
  ThreadEnvMode,
} from "./settings.serverShared";
import { ProviderKind } from "../orchestration/orchestration.provider";

const CodexModelOptionsPatch = Schema.Struct({
  reasoningEffort: Schema.optionalKey(CodexModelOptions.fields.reasoningEffort),
  fastMode: Schema.optionalKey(CodexModelOptions.fields.fastMode),
});

const ClaudeModelOptionsPatch = Schema.Struct({
  thinking: Schema.optionalKey(ClaudeModelOptions.fields.thinking),
  effort: Schema.optionalKey(ClaudeModelOptions.fields.effort),
  fastMode: Schema.optionalKey(ClaudeModelOptions.fields.fastMode),
  contextWindow: Schema.optionalKey(ClaudeModelOptions.fields.contextWindow),
});

const CopilotModelOptionsPatch = Schema.Struct({
  reasoningEffort: Schema.optionalKey(CopilotModelOptions.fields.reasoningEffort),
});

const OpencodeModelOptionsPatch = Schema.Struct({
  reasoningEffort: Schema.optionalKey(OpencodeModelOptions.fields.reasoningEffort),
});

const PiModelOptionsPatch = Schema.Struct({
  thinkingLevel: Schema.optionalKey(PiModelOptions.fields.thinkingLevel),
});

const CursorModelOptionsPatch = Schema.Struct({
  reasoning: Schema.optionalKey(CursorModelOptions.fields.reasoning),
  contextWindow: Schema.optionalKey(CursorModelOptions.fields.contextWindow),
  fastMode: Schema.optionalKey(CursorModelOptions.fields.fastMode),
  thinking: Schema.optionalKey(CursorModelOptions.fields.thinking),
});

const MuseModelOptionsPatch = Schema.Struct({
  reasoningEffort: Schema.optionalKey(MuseModelOptions.fields.reasoningEffort),
});

const DevinModelOptionsPatch = Schema.Struct({
  reasoning: Schema.optionalKey(DevinModelOptions.fields.reasoning),
  contextWindow: Schema.optionalKey(DevinModelOptions.fields.contextWindow),
  fastMode: Schema.optionalKey(DevinModelOptions.fields.fastMode),
  thinking: Schema.optionalKey(DevinModelOptions.fields.thinking),
});

const AntigravityModelOptionsPatch = Schema.Struct({
  reasoning: Schema.optionalKey(AntigravityModelOptions.fields.reasoning),
});

const ModelSelectionPatch = Schema.Union([
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("codex")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(CodexModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("claudeAgent")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(ClaudeModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("cliProxy")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("copilot")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(CopilotModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("opencode")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(OpencodeModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("opencodeV2")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(Schema.Struct({ variant: Schema.optional(TrimmedNonEmptyString) })),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("pi")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(PiModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("ohMyPi")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(
      Schema.Struct({ thinkingLevel: Schema.optionalKey(OhMyPiModelOptions.fields.thinkingLevel) }),
    ),
    subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("cursor")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(CursorModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("devin")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(DevinModelOptionsPatch),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("muse")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(MuseModelOptionsPatch),
    subProviderID: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    provider: Schema.optionalKey(Schema.Literal("antigravity")),
    model: Schema.optionalKey(TrimmedNonEmptyString),
    options: Schema.optionalKey(AntigravityModelOptionsPatch),
  }),
]);

const ProviderSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ServerSettingsPatch = Schema.Struct({
  greetingName: Schema.optionalKey(GreetingName),
  moments: Schema.optionalKey(MomentsMode),
  enableAssistantStreaming: Schema.optionalKey(Schema.Boolean),
  enableThinkingStreaming: Schema.optionalKey(Schema.Boolean),
  promptSuggestions: Schema.optionalKey(Schema.Boolean),
  generatedPromptSuggestions: Schema.optionalKey(Schema.Boolean),
  workspaceFallbackThreads: Schema.optionalKey(Schema.Boolean),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvMode),
  defaultChatCwd: Schema.optionalKey(Schema.String),
  terminalShells: Schema.optionalKey(TerminalShellSettingsPatch),
  textGenerationModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelectionPatch)),
  observability: Schema.optionalKey(
    Schema.Struct({
      otlpTracesUrl: Schema.optionalKey(Schema.String),
      otlpMetricsUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  mobileRemoteControl: Schema.optionalKey(
    Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) }),
  ),
  agentBrowserPreference: Schema.optionalKey(AgentBrowserPreference),
  computerUseEnabled: Schema.optionalKey(Schema.Boolean),
  computerUseDeliveryMode: Schema.optionalKey(ComputerUseDeliveryMode),
  hasSeenComputerUsePrompt: Schema.optionalKey(Schema.Boolean),
  computerUseCheckInIntervalMs: Schema.optionalKey(ComputerUseCheckInIntervalMs),
  computerUseActionTimeoutMs: Schema.optionalKey(ComputerUseActionTimeoutMs),
  hiddenComposerProviders: Schema.optionalKey(Schema.Array(ProviderKind)),
  delegatedThreadModelChoice: Schema.optionalKey(DelegatedThreadModelChoice),
  ...InyosiraIdleSettingsPatchFields,
  ...TerminalActivitySettingsPatchFields,
  ...TerminalPasteSettingsPatchFields,
  ...TerminalLifecycleSettingsPatchFields,
  ...TerminalCommandSuggestionSettingsPatchFields,
  ...SearchSettingsPatchFields,
  ...AgentAccessSettingsPatchFields,
  providers: Schema.optionalKey(
    Schema.Struct({
      codex: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsPatch.fields,
          homePath: Schema.optionalKey(Schema.String),
        }),
      ),
      claudeAgent: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsPatch.fields,
          rollout: Schema.optionalKey(
            Schema.Struct({
              modernTaskExposure: Schema.optionalKey(Schema.Boolean),
              boundedHookProgress: Schema.optionalKey(Schema.Boolean),
              forwardedSubagentText: Schema.optionalKey(Schema.Boolean),
              mcpControls: Schema.optionalKey(Schema.Boolean),
              fileCheckpointRewind: Schema.optionalKey(Schema.Boolean),
              nativeFork: Schema.optionalKey(Schema.Boolean),
            }),
          ),
          maxSubagentSpawnDepth: Schema.optionalKey(ClaudeSubagentCap),
          maxConcurrentSubagents: Schema.optionalKey(ClaudeSubagentCap),
        }),
      ),
      cliProxy: Schema.optionalKey(
        Schema.Struct({
          enabled: Schema.optionalKey(Schema.Boolean),
          configPath: Schema.optionalKey(Schema.String),
        }),
      ),
      copilot: Schema.optionalKey(ProviderSettingsPatch),
      opencode: Schema.optionalKey(ProviderSettingsPatch),
      opencodeV2: Schema.optionalKey(
        Schema.Struct({
          enabled: Schema.optionalKey(Schema.Boolean),
          binaryPath: Schema.optionalKey(Schema.String),
          profileRoot: Schema.optionalKey(Schema.String),
          connectionMode: Schema.optionalKey(Schema.Literals(["shared", "isolated"])),
          serviceFile: Schema.optionalKey(Schema.String),
          nativeServiceTrust: Schema.optionalKey(OpencodeV2NativeServiceTrust),
          nativePluginConfigRoot: Schema.optionalKey(OpencodeV2PluginConfigRoot),
          remoteBinaryPath: Schema.optionalKey(Schema.String),
        }),
      ),
      pi: Schema.optionalKey(ProviderSettingsPatch),
      ohMyPi: Schema.optionalKey(ProviderSettingsPatch),
      cursor: Schema.optionalKey(
        Schema.Struct({
          ...ProviderSettingsPatch.fields,
          apiEndpoint: Schema.optionalKey(Schema.String),
        }),
      ),
      devin: Schema.optionalKey(ProviderSettingsPatch),
      muse: Schema.optionalKey(
        Schema.Struct({
          enabled: Schema.optionalKey(Schema.Boolean),
          binaryPath: Schema.optionalKey(Schema.String),
        }),
      ),
      antigravity: Schema.optionalKey(
        Schema.Struct({
          enabled: Schema.optionalKey(Schema.Boolean),
          binaryPath: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
export type ServerSettingsPatch = typeof ServerSettingsPatch.Type;
