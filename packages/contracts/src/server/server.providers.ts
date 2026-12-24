import { Schema } from "effect";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../core/baseSchemas";
import { ModelCapabilities } from "../core/model";
import { SERVER_DISCOVERY_PROVIDER_LABELS } from "../constants/provider.constant";
import { ProviderKind, ProviderInteractionMode, RuntimeMode } from "../orchestration/orchestration";
import { ServerProviderModeGroups } from "./server.providerModes";
import { ServerProviderUsageLimits } from "./usageLimits";

const KeybindingsMalformedConfigIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.malformed-config"),
  message: TrimmedNonEmptyString,
});

const KeybindingsInvalidEntryIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.invalid-entry"),
  message: TrimmedNonEmptyString,
  index: Schema.Number,
});

export const ServerConfigIssue = Schema.Union([
  KeybindingsMalformedConfigIssue,
  KeybindingsInvalidEntryIssue,
]);
export type ServerConfigIssue = typeof ServerConfigIssue.Type;

export const ServerConfigIssues = Schema.Array(ServerConfigIssue);

export const ServerProviderState = Schema.Literals(["ready", "warning", "error", "disabled"]);
export type ServerProviderState = typeof ServerProviderState.Type;

export const ServerProviderAuthStatus = Schema.Literals([
  "authenticated",
  "unauthenticated",
  "unknown",
]);
export type ServerProviderAuthStatus = typeof ServerProviderAuthStatus.Type;

export const ServerProviderAuth = Schema.Struct({
  status: ServerProviderAuthStatus,
  type: Schema.optional(TrimmedNonEmptyString),
  label: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderAuth = typeof ServerProviderAuth.Type;

export const ServerProviderModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  isCustom: Schema.Boolean,
  capabilities: Schema.NullOr(ModelCapabilities),
  /** Native catalog directory when effort evidence is workspace-specific. */
  effortCatalogDirectory: Schema.optional(TrimmedNonEmptyString),
  /** Sub-provider group label for display grouping (e.g. "Anthropic", "OpenAI"). Optional — only set by aggregator providers like OpenCode. */
  group: Schema.optional(TrimmedNonEmptyString),
  /** Sub-provider ID for routing (e.g. "openrouter", "google"). Used by the adapter to send the correct providerID in API calls. */
  subProviderID: Schema.optional(TrimmedNonEmptyString),
  /** Catalog browsing is not credential proof; only native discovery establishes selectability. */
  availability: Schema.optional(Schema.Literals(["available", "requires-setup"])),
  /**
   * True when selecting this catalog model may send content for provider
   * training/product improvement (e.g. Muse Contributor models). Clients must
   * disclose this before project content is sent; never present as non-training.
   */
  contributorTraining: Schema.optional(Schema.Boolean),
});
export type ServerProviderModel = typeof ServerProviderModel.Type;

export const ServerProviderSlashCommandInput = Schema.Struct({
  hint: TrimmedNonEmptyString,
});
export type ServerProviderSlashCommandInput = typeof ServerProviderSlashCommandInput.Type;

export const ServerProviderSlashCommand = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  input: Schema.optional(ServerProviderSlashCommandInput),
});
export type ServerProviderSlashCommand = typeof ServerProviderSlashCommand.Type;

export const ServerProviderSlashCommands = Schema.Array(ServerProviderSlashCommand);
export type ServerProviderSlashCommands = typeof ServerProviderSlashCommands.Type;

export const ServerProviderModelDiscovery = Schema.Struct({
  status: Schema.Literals(["live", "empty", "unavailable", "invalid"]),
  source: TrimmedNonEmptyString,
  version: Schema.optional(TrimmedNonEmptyString),
  durationMs: NonNegativeInt,
});
export type ServerProviderModelDiscovery = typeof ServerProviderModelDiscovery.Type;

export const ServerProviderSkill = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  displayName: Schema.optional(TrimmedNonEmptyString),
  description: Schema.optional(TrimmedNonEmptyString),
  shortDescription: Schema.optional(TrimmedNonEmptyString),
  scope: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderSkill = typeof ServerProviderSkill.Type;

export const ServerProviderSkills = Schema.Array(ServerProviderSkill);
export type ServerProviderSkills = typeof ServerProviderSkills.Type;

export const ServerProviderRecovery = Schema.Struct({
  operationId: TrimmedNonEmptyString,
  generation: NonNegativeInt,
  attempt: NonNegativeInt,
  maxAttempts: NonNegativeInt,
  trigger: Schema.Literals(["startup", "background", "manual"]),
  status: Schema.Literals(["retrying", "recovered", "exhausted"]),
});
export type ServerProviderRecovery = typeof ServerProviderRecovery.Type;

export const ServerProviderFailureClassification = Schema.Literals([
  "retryable",
  "user-action-required",
]);
export type ServerProviderFailureClassification = typeof ServerProviderFailureClassification.Type;

export const ServerProviderFailureReason = Schema.Literals([
  "command-not-found",
  "startup-timeout",
  "process-failed",
  "connection-refused",
  "authentication-required",
  "unsupported-version",
  "invalid-binary-path",
  "configuration-required",
]);
export type ServerProviderFailureReason = typeof ServerProviderFailureReason.Type;

export const ServerProviderFailure = Schema.Struct({
  classification: ServerProviderFailureClassification,
  reason: ServerProviderFailureReason,
});
export type ServerProviderFailure = typeof ServerProviderFailure.Type;

export const CliProxyDiagnosticCode = Schema.Literals([
  "configuration-invalid",
  "credential-missing",
  "claude-cli-unavailable",
  "cli-proxy-unavailable",
  "service-configuration-unverified",
  "direct-process-configuration-conflict",
  "startup-failed",
  "activation-unavailable",
  "proxy-not-ready",
  "authentication-failed",
  "catalog-unavailable",
  "catalog-invalid",
  "catalog-empty",
  "selected-model-unavailable",
]);
export type CliProxyDiagnosticCode = typeof CliProxyDiagnosticCode.Type;

export const CliProxyDiagnosticAction = Schema.Literals([
  "review-configuration",
  "update-credentials",
  "install-or-configure-claude",
  "install-cli-proxy",
  "verify-service-configuration",
  "resolve-process-configuration",
  "retry-activation",
  "none",
  "wait-and-refresh",
  "review-proxy-configuration",
  "configure-proxy-models",
  "choose-available-model",
]);
export type CliProxyDiagnosticAction = typeof CliProxyDiagnosticAction.Type;

export const CliProxyDiagnostic = Schema.Struct({
  code: CliProxyDiagnosticCode,
  classification: ServerProviderFailureClassification,
  action: CliProxyDiagnosticAction,
});
export type CliProxyDiagnostic = typeof CliProxyDiagnostic.Type;

/** Installed PATH evidence must never be presented as the connected server's version. */
export const CliProxyVersion = Schema.Struct({
  recommendedVersion: TrimmedNonEmptyString,
  runtimeVersion: Schema.NullOr(TrimmedNonEmptyString),
  installedVersion: Schema.NullOr(TrimmedNonEmptyString),
  installation: Schema.Literals(["homebrew", "unknown"]),
  updateSource: Schema.optional(Schema.Literals(["runtime", "installed"])),
});
export type CliProxyVersion = typeof CliProxyVersion.Type;

/** How a provider adapter handles a model change on an existing session. */
export const ServerProviderSessionModelSwitch = Schema.Literals([
  "in-session",
  "restart-session",
  "unsupported",
]);
export type ServerProviderSessionModelSwitch = typeof ServerProviderSessionModelSwitch.Type;

export const ServerProvider = Schema.Struct({
  provider: ProviderKind,
  /** Explicit isolated development composition, never a public-release availability flag. */
  developmentOnly: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  version: Schema.NullOr(TrimmedNonEmptyString),
  status: ServerProviderState,
  auth: ServerProviderAuth,
  runtimeUpdateRecommended: Schema.optional(TrimmedNonEmptyString),
  nativeAgents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: TrimmedNonEmptyString,
        name: TrimmedNonEmptyString,
        description: Schema.optional(Schema.String),
        mode: Schema.optional(Schema.Literals(["primary", "subagent", "all"])),
        systemPromptHash: Schema.optional(TrimmedNonEmptyString),
      }),
    ),
  ),
  checkedAt: IsoDateTime,
  initialProbeComplete: Schema.optional(Schema.Boolean),
  message: Schema.optional(TrimmedNonEmptyString),
  recovery: Schema.optional(ServerProviderRecovery),
  modelRecovery: Schema.optional(ServerProviderRecovery),
  failure: Schema.optional(ServerProviderFailure),
  cliProxyDiagnostic: Schema.optional(CliProxyDiagnostic),
  cliProxyVersion: Schema.optional(CliProxyVersion),
  models: Schema.Array(ServerProviderModel),
  modelDiscovery: Schema.optional(ServerProviderModelDiscovery),
  usageLimits: Schema.optional(ServerProviderUsageLimits),
  slashCommands: ServerProviderSlashCommands,
  skills: ServerProviderSkills,
  /**
   * Capability only: whether a local provider runtime can serve a remote workspace. It does
   * not encode health; readiness lives in `enabled`, `installed`, `initialProbeComplete`,
   * `status`, and `auth`, which apply identically to local and remote workspaces.
   */
  supportsLocalRuntimeRemoteWorkspace: Schema.optional(Schema.Boolean),
  /**
   * Access/interaction modes this provider is qualified to run. Absent means
   * existing-provider behavior (no new restriction). When present, clients and
   * server admission must reject unlisted modes before native side effects.
   */
  supportedRuntimeModes: Schema.optional(Schema.Array(RuntimeMode)),
  supportedInteractionModes: Schema.optional(Schema.Array(ProviderInteractionMode)),
  /** Human-readable reason an unlisted mode is unavailable, shown next to the disabled control. */
  unsupportedModeReason: Schema.optional(TrimmedNonEmptyString),
  /**
   * Mode groups the composer renders for this provider. Absent (older servers) means
   * the client renders the legacy Mode and Access menus.
   */
  modeGroups: Schema.optional(ServerProviderModeGroups),
  supportsSteer: Schema.optional(Schema.Boolean),
  supportsAttachments: Schema.optional(Schema.Boolean),
  /** Per-subagent Stop is available (Stop-all is separate and unchanged). */
  subagentStop: Schema.optional(Schema.Boolean),
  /**
   * The adapter's session model-switch capability. Absent (older servers) means no
   * client-side restriction; `unsupported` pins a started session to its model.
   */
  sessionModelSwitch: Schema.optional(ServerProviderSessionModelSwitch),
  turnControl: Schema.optional(
    Schema.Struct({
      nativeSteer: Schema.Boolean,
      interruptTarget: Schema.Literals(["exact-turn", "current-session"]),
      activeTurnInspection: Schema.Literals(["authoritative", "best-effort", "unavailable"]),
      continuation: Schema.Boolean,
    }),
  ),
});
export type ServerProvider = typeof ServerProvider.Type;

export const ServerProviders = Schema.Array(ServerProvider);
export type ServerProviders = typeof ServerProviders.Type;

export const ServerDiscoverySource = Schema.Literals(["project", "user", "system", "config"]);
export type ServerDiscoverySource = typeof ServerDiscoverySource.Type;

export const ServerDiscoveryProviderLabel = Schema.Literals(SERVER_DISCOVERY_PROVIDER_LABELS);
export type ServerDiscoveryProviderLabel = typeof ServerDiscoveryProviderLabel.Type;

const ServerDiscoveredEntryBase = Schema.Struct({
  id: TrimmedNonEmptyString,
  provider: ServerDiscoveryProviderLabel,
  name: TrimmedNonEmptyString,
  source: ServerDiscoverySource,
  description: Schema.optional(TrimmedNonEmptyString),
  sourcePath: Schema.optional(TrimmedNonEmptyString),
});

export const ServerDiscoveredAgent = ServerDiscoveredEntryBase;
export type ServerDiscoveredAgent = typeof ServerDiscoveredAgent.Type;

export const ServerDiscoveredAgents = Schema.Array(ServerDiscoveredAgent);
export type ServerDiscoveredAgents = typeof ServerDiscoveredAgents.Type;

export const ServerDiscoveredSkill = Schema.Struct({
  ...ServerDiscoveredEntryBase.fields,
  displayName: Schema.optional(TrimmedNonEmptyString),
});
export type ServerDiscoveredSkill = typeof ServerDiscoveredSkill.Type;

export const ServerDiscoveredSkills = Schema.Array(ServerDiscoveredSkill);
export type ServerDiscoveredSkills = typeof ServerDiscoveredSkills.Type;

export const ServerDiscoveryCatalog = Schema.Struct({
  agents: ServerDiscoveredAgents,
  skills: ServerDiscoveredSkills,
});
export type ServerDiscoveryCatalog = typeof ServerDiscoveryCatalog.Type;
