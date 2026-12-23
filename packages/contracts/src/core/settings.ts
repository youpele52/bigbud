import { Effect } from "effect";
import {
  BROWSER_SEARCH_ENGINES,
  BROWSER_TAB_LIMIT_MAX,
  BROWSER_TAB_LIMIT_MIN,
  DEFAULT_BROWSER_SEARCH_ENGINE,
  DEFAULT_BROWSER_TAB_LIMIT,
} from "../constants/browser.constant";
import { TerminalInteractionSettingsFields } from "./settings.terminal";
import { DEFAULT_TERMINAL_SHELL_SETTINGS, TerminalShellSettings } from "./settings.terminalShell";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { TrimmedString } from "./baseSchemas";
import { NotificationClientSettingsFields } from "./settings.notifications";
import { SettingsHiddenProviders } from "./settings.retiredProviders";
import { ModelSelection } from "../orchestration/orchestration.provider";
import {
  TIMESTAMP_FORMATS,
  DEFAULT_TIMESTAMP_FORMAT,
  SIDEBAR_PROJECT_SORT_ORDERS,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  SIDEBAR_THREAD_SORT_ORDERS,
  DEFAULT_SIDEBAR_THREAD_SORT_ORDER,
  THREAD_ENV_MODES,
} from "../constants/settings.constant";
import { ThreadRetentionPolicy } from "./settings.threadRetention";
import { InyosiraIdleSettingsFields } from "./settings.inyosira";
import { TerminalActivitySettingsFields } from "./settings.terminalActivity";
import { TerminalPasteSettingsFields } from "./settings.terminalPaste";
import { TerminalLifecycleSettingsFields } from "./settings.terminalLifecycle";
import { FileAccessPermissionLevel, SearchSettingsFields } from "./settings.search";
import { AgentAccessClientSettingsFields, AgentAccessSettingsFields } from "./settings.agentAccess";
import { AntigravitySettings } from "./settings.antigravity";
import { MuseSettings } from "./settings.muse";
import { OpencodeV2DevelopmentSettings } from "./settings.opencodeV2";
import { GreetingName } from "./settings.greeting";
import { ComputerUseDeliveryMode } from "./settings.computerUsePolicy";
import {
  AgentBrowserPreference,
  ClaudeSubagentCap,
  ComputerUseActionTimeoutMs,
  ComputerUseCheckInIntervalMs,
  DEFAULT_COMPUTER_USE_ACTION_TIMEOUT_MS,
  DEFAULT_COMPUTER_USE_CHECK_IN_INTERVAL_MS,
  DelegatedThreadModelChoice,
  ThreadEnvMode,
} from "./settings.serverShared";

export * from "./settings.antigravity";
export * from "./settings.muse";
export * from "./settings.notifications";
export * from "./settings.serverPatch";
export * from "./settings.threadRetention";
export * from "./settings.inyosira";
export {
  AgentBrowserPreference,
  ClaudeSubagentCap,
  COMPUTER_USE_ACTION_TIMEOUT_MS_MAX,
  COMPUTER_USE_ACTION_TIMEOUT_MS_MIN,
  COMPUTER_USE_CHECK_IN_INTERVAL_MS_MAX,
  COMPUTER_USE_CHECK_IN_INTERVAL_MS_MIN,
  ComputerUseActionTimeoutMs,
  ComputerUseCheckInIntervalMs,
  DEFAULT_COMPUTER_USE_ACTION_TIMEOUT_MS,
  DEFAULT_COMPUTER_USE_CHECK_IN_INTERVAL_MS,
  DelegatedThreadModelChoice,
  ThreadEnvMode,
} from "./settings.serverShared";

const DEFAULT_CHAT_CWD = "~/Documents";

export {
  TIMESTAMP_FORMATS,
  DEFAULT_TIMESTAMP_FORMAT,
  SIDEBAR_PROJECT_SORT_ORDERS,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  SIDEBAR_THREAD_SORT_ORDERS,
  DEFAULT_SIDEBAR_THREAD_SORT_ORDER,
  THREAD_ENV_MODES,
};

// ── Client Settings (local-only) ───────────────────────────────

export const TimestampFormat = Schema.Literals(TIMESTAMP_FORMATS);
export type TimestampFormat = typeof TimestampFormat.Type;

export const SidebarProjectSortOrder = Schema.Literals(SIDEBAR_PROJECT_SORT_ORDERS);
export type SidebarProjectSortOrder = typeof SidebarProjectSortOrder.Type;

export const SidebarThreadSortOrder = Schema.Literals(SIDEBAR_THREAD_SORT_ORDERS);
export type SidebarThreadSortOrder = typeof SidebarThreadSortOrder.Type;

export const TERMINAL_FONT_FAMILIES = [
  "jetbrains-mono-nerd-font",
  "meslo-nerd-font-mono",
  "system-monospace",
] as const;
export const TERMINAL_FONT_SIZES = [11, 12, 13, 14, 15, 16, 17, 18] as const;
export const DESKTOP_WINDOW_MATERIALS = ["automatic", "solid", "translucent"] as const;
export const TERMINAL_FONT_SIZE_MIN = TERMINAL_FONT_SIZES[0];
export const TERMINAL_FONT_SIZE_MAX = 18;
export const CONTEXT_WINDOW_WARNING_THRESHOLD_MIN = 60_000;
export const CONTEXT_WINDOW_WARNING_THRESHOLD_MAX = 1_000_000;
export const DEFAULT_CONTEXT_WINDOW_WARNING_THRESHOLD = 120_000;

export const TerminalFontFamily = Schema.Literals(TERMINAL_FONT_FAMILIES);
export const TerminalGpuAcceleration = Schema.Literals(["auto", "on", "off"]);
export type TerminalGpuAcceleration = typeof TerminalGpuAcceleration.Type;
export type TerminalFontFamily = typeof TerminalFontFamily.Type;
export const DesktopWindowMaterial = Schema.Literals(DESKTOP_WINDOW_MATERIALS);
export type DesktopWindowMaterial = typeof DesktopWindowMaterial.Type;
const TerminalFontSize = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(TERMINAL_FONT_SIZE_MIN),
).check(Schema.isLessThanOrEqualTo(TERMINAL_FONT_SIZE_MAX));
const ContextWindowWarningThreshold = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(CONTEXT_WINDOW_WARNING_THRESHOLD_MIN),
).check(Schema.isLessThanOrEqualTo(CONTEXT_WINDOW_WARNING_THRESHOLD_MAX));

export const ClientSettingsSchema = Schema.Struct({
  browserSearchEngine: Schema.Literals(BROWSER_SEARCH_ENGINES).pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_BROWSER_SEARCH_ENGINE)),
  ),
  browserTabLimit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(BROWSER_TAB_LIMIT_MIN),
    Schema.isLessThanOrEqualTo(BROWSER_TAB_LIMIT_MAX),
  ).pipe(Schema.withDecodingDefault(Effect.sync(() => DEFAULT_BROWSER_TAB_LIMIT))),
  openWebLinksInApp: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  confirmThreadArchive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  confirmThreadDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  diffWordWrap: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  sidebarProjectSortOrder: SidebarProjectSortOrder.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_SIDEBAR_PROJECT_SORT_ORDER)),
  ),
  sidebarThreadSortOrder: SidebarThreadSortOrder.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_SIDEBAR_THREAD_SORT_ORDER)),
  ),
  sidebarChatsSortOrder: SidebarThreadSortOrder.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_SIDEBAR_THREAD_SORT_ORDER)),
  ),
  timestampFormat: TimestampFormat.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_TIMESTAMP_FORMAT)),
  ),
  terminalFontFamily: TerminalFontFamily.pipe(
    Schema.withDecodingDefault(
      Effect.sync(() => "jetbrains-mono-nerd-font" as const satisfies TerminalFontFamily),
    ),
  ),
  windowMaterial: DesktopWindowMaterial.pipe(
    Schema.withDecodingDefault(
      Effect.sync(() => "automatic" as const satisfies DesktopWindowMaterial),
    ),
  ),
  terminalFontSize: TerminalFontSize.pipe(Schema.withDecodingDefault(Effect.sync(() => 12))),
  terminalGpuAcceleration: TerminalGpuAcceleration.pipe(
    Schema.withDecodingDefault(Effect.sync(() => "auto" as const)),
  ),
  // Terminal theme names per app appearance. "bigbud" is the app-derived theme; unknown names
  // resolve to it at runtime so the built-in catalog can evolve without a schema migration.
  terminalThemeDark: Schema.String.pipe(Schema.withDecodingDefault(Effect.sync(() => "bigbud"))),
  terminalThemeLight: Schema.String.pipe(Schema.withDecodingDefault(Effect.sync(() => "bigbud"))),
  ...TerminalInteractionSettingsFields,
  contextWindowWarningThresholdTokens: ContextWindowWarningThreshold.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_CONTEXT_WINDOW_WARNING_THRESHOLD)),
  ),
  ...NotificationClientSettingsFields,
  fileAccessPermissionLevel: FileAccessPermissionLevel.pipe(
    Schema.withDecodingDefault(Effect.sync(() => "none" as const)),
  ),
  hasSeenFileAccessPrompt: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
  hasSeenWelcomeTour: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  ...AgentAccessClientSettingsFields,
});
export type ClientSettings = typeof ClientSettingsSchema.Type;

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = Schema.decodeSync(ClientSettingsSchema)({});

// ── Server Settings (server-authoritative) ────────────────────

const makeBinaryPathSetting = (fallback: string) =>
  TrimmedString.pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformEffect({
        decode: (value) => Effect.succeed(value || fallback),
        encode: (value) => Effect.succeed(value),
      }),
    ),
    Schema.withDecodingDefault(Effect.sync(() => fallback)),
  );

export const CodexSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  binaryPath: makeBinaryPathSetting("codex"),
  homePath: TrimmedString.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type CodexSettings = typeof CodexSettings.Type;

export const ClaudeRolloutSettings = Schema.Struct({
  modernTaskExposure: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  boundedHookProgress: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  forwardedSubagentText: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  mcpControls: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  fileCheckpointRewind: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  nativeFork: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
});
export type ClaudeRolloutSettings = typeof ClaudeRolloutSettings.Type;

export const ClaudeSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  binaryPath: makeBinaryPathSetting("claude"),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
  rollout: ClaudeRolloutSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
  maxSubagentSpawnDepth: ClaudeSubagentCap.pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
  maxConcurrentSubagents: ClaudeSubagentCap.pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),
});
export type ClaudeSettings = typeof ClaudeSettings.Type;

export const CliProxySettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  configPath: TrimmedString.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
});
export type CliProxySettings = typeof CliProxySettings.Type;

export const CopilotSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  binaryPath: makeBinaryPathSetting("copilot"),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type CopilotSettings = typeof CopilotSettings.Type;

export const OpencodeSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  binaryPath: makeBinaryPathSetting("opencode"),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type OpencodeSettings = typeof OpencodeSettings.Type;

export const PiSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  binaryPath: makeBinaryPathSetting("pi"),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type PiSettings = typeof PiSettings.Type;

export const OhMyPiSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  binaryPath: makeBinaryPathSetting("omp"),
  customModels: PiSettings.fields.customModels,
});
export type OhMyPiSettings = typeof OhMyPiSettings.Type;

export const CursorSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  /** Grok Build (`grok`, `agent`) or the legacy Cursor `agent`; detected via `--version`. */
  binaryPath: makeBinaryPathSetting("agent"),
  /** Legacy Cursor CLI only (`-e`); Grok Build ignores it. */
  apiEndpoint: TrimmedString.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type CursorSettings = typeof CursorSettings.Type;

export const DevinSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  binaryPath: makeBinaryPathSetting("devin"),
  customModels: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.sync(() => []))),
});
export type DevinSettings = typeof DevinSettings.Type;

export const ObservabilitySettings = Schema.Struct({
  otlpTracesUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
  otlpMetricsUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
});
export type ObservabilitySettings = typeof ObservabilitySettings.Type;

export const MobileRemoteControlSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
});
export type MobileRemoteControlSettings = typeof MobileRemoteControlSettings.Type;

export const ServerSettings = Schema.Struct({
  greetingName: GreetingName.pipe(Schema.withDecodingDefault(Effect.sync(() => ""))),
  enableAssistantStreaming: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  enableThinkingStreaming: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  /** Show the provider's suggested next prompt after a settled turn (Phase 7). */
  promptSuggestions: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => true))),
  /** Generate one with the thread's model when the provider has none (an extra model call). */
  generatedPromptSuggestions: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  /** Start a thread in another project when this thread cannot reach it directly. */
  workspaceFallbackThreads: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  defaultThreadEnvMode: ThreadEnvMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => "local" as const satisfies ThreadEnvMode)),
  ),
  defaultChatCwd: TrimmedString.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_CHAT_CWD)),
  ),
  terminalShells: TerminalShellSettings.pipe(
    Schema.withDecodingDefault(
      Effect.sync(() => ({ ...DEFAULT_TERMINAL_SHELL_SETTINGS, hostDefaults: {} })),
    ),
  ),
  textGenerationModelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.sync(() => null)),
  ),

  // Provider specific settings
  providers: Schema.Struct({
    codex: CodexSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    claudeAgent: ClaudeSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    cliProxy: CliProxySettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    copilot: CopilotSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    opencode: OpencodeSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    opencodeV2: OpencodeV2DevelopmentSettings.pipe(
      Schema.withDecodingDefault(Effect.sync(() => ({}))),
    ),
    pi: PiSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    ohMyPi: OhMyPiSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    cursor: CursorSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    devin: DevinSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    muse: MuseSettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
    antigravity: AntigravitySettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
  }).pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
  observability: ObservabilitySettings.pipe(Schema.withDecodingDefault(Effect.sync(() => ({})))),
  mobileRemoteControl: MobileRemoteControlSettings.pipe(
    Schema.withDecodingDefault(Effect.sync(() => ({}))),
  ),
  threadRetentionPolicy: ThreadRetentionPolicy.pipe(
    Schema.withDecodingDefault(Effect.sync(() => "never" as const)),
  ),
  agentBrowserPreference: AgentBrowserPreference.pipe(
    Schema.withDecodingDefault(
      Effect.sync(() => "bigbud" as const satisfies AgentBrowserPreference),
    ),
  ),
  computerUseEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.sync(() => false))),
  computerUseDeliveryMode: ComputerUseDeliveryMode.pipe(
    Schema.withDecodingDefault(Effect.sync(() => "background" as const)),
  ),
  hasSeenComputerUsePrompt: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
  computerUseCheckInIntervalMs: ComputerUseCheckInIntervalMs.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_COMPUTER_USE_CHECK_IN_INTERVAL_MS)),
  ),
  computerUseActionTimeoutMs: ComputerUseActionTimeoutMs.pipe(
    Schema.withDecodingDefault(Effect.sync(() => DEFAULT_COMPUTER_USE_ACTION_TIMEOUT_MS)),
  ),
  /** Server-side so delegation can honor it with no client connected (OD1). */
  hiddenComposerProviders: SettingsHiddenProviders.pipe(
    Schema.withDecodingDefault(Effect.sync(() => [])),
  ),
  delegatedThreadModelChoice: DelegatedThreadModelChoice.pipe(
    Schema.withDecodingDefault(
      Effect.sync(() => "agent" as const satisfies DelegatedThreadModelChoice),
    ),
  ),
  ...InyosiraIdleSettingsFields,
  ...TerminalActivitySettingsFields,
  ...TerminalPasteSettingsFields,
  ...TerminalLifecycleSettingsFields,
  ...SearchSettingsFields,
  ...AgentAccessSettingsFields,
});
export type ServerSettings = typeof ServerSettings.Type;

export const DEFAULT_SERVER_SETTINGS: ServerSettings = Schema.decodeSync(ServerSettings)({});

export class ServerSettingsError extends Schema.TaggedError<ServerSettingsError>()(
  "ServerSettingsError",
  {
    settingsPath: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Server settings error at ${this.settingsPath}: ${this.detail}`;
  }
}

// ── Unified type ─────────────────────────────────────────────────────

export type UnifiedSettings = ServerSettings & ClientSettings;
export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  ...DEFAULT_CLIENT_SETTINGS,
};
