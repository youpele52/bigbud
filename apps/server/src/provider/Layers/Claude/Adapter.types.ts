/**
 * ClaudeAdapter types, interfaces, and constants.
 *
 * @module ClaudeAdapter.types
 */
import type {
  Options as ClaudeQueryOptions,
  PermissionMode,
  PermissionUpdate,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  ApprovalRequestId,
  CanonicalItemType,
  CanonicalRequestType,
  ModelCapabilities,
  ProviderApprovalDecision,
  ProviderRuntimeEvent,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderUserInputAnswers,
  RuntimeContentStreamKind,
  ThreadId,
  ThreadTokenUsageSnapshot,
  TurnId,
  UserInputQuestion,
} from "@bigbud/contracts";
import type { Deferred, Effect, Fiber, Queue } from "effect";
import type { EventNdjsonLogger } from "../EventNdjsonLogger.ts";
import type { ProviderAdapterError, ProviderAdapterProcessError } from "../../Errors.ts";
import type { RemoteWorkspaceReadinessProbe } from "../../../remote-workspace-bridge/remoteWorkspaceReadiness.ts";
import type { McpServerStatusEntry } from "@bigbud/contracts";
import type { ClaudeInterruptReceipt, ClaudeQueryRuntime } from "./Adapter.sdk.ts";
import type { ClaudeTaskState } from "./Adapter.tasks.ts";
import type { ClaudeRequestLedger } from "./Adapter.requestLedger.ts";
import type { ClaudeMcpDeliveryProbe } from "./Adapter.mcpDelivery.ts";

export type { ClaudeQueryRuntime } from "./Adapter.sdk.ts";

export const PROVIDER = "claudeAgent" as const;

/** Native Claude Code task events are harness features, independent of the model connection. */
export const CLAUDE_HARNESS_CAPABILITIES = Object.freeze({ providerSubagents: true });

type WithoutSessionEpoch<T> = T extends unknown ? Omit<T, "sessionEpoch"> : never;
export type UnstampedProviderRuntimeEvent = WithoutSessionEpoch<ProviderRuntimeEvent>;

export type ClaudeTextStreamKind = Extract<
  RuntimeContentStreamKind,
  "assistant_text" | "reasoning_text"
>;
export type ClaudeToolResultStreamKind = Extract<
  RuntimeContentStreamKind,
  "command_output" | "file_change_output"
>;

export type PromptQueueItem =
  | {
      readonly type: "message";
      readonly message: SDKUserMessage;
    }
  | {
      readonly type: "terminate";
    };

export interface ClaudeResumeState {
  readonly threadId?: ThreadId;
  readonly resume?: string;
  readonly resumeSessionAt?: string;
  readonly turnCount?: number;
}

export interface ClaudeTurnState {
  readonly turnId: TurnId;
  /** Background SDK output may create a synthetic turn before the next prompt. */
  readonly synthetic: boolean;
  readonly startedAt: string;
  readonly items: Array<unknown>;
  readonly assistantTextBlocks: Map<number, AssistantTextBlockState>;
  readonly assistantTextBlockOrder: Array<AssistantTextBlockState>;
  readonly capturedProposedPlanKeys: Set<string>;
  lastAssistantAborted?: boolean;
  nextSyntheticAssistantBlockIndex: number;
}

export interface AssistantTextBlockState {
  readonly itemId: string;
  readonly blockIndex: number;
  emittedTextDelta: boolean;
  fallbackText: string;
  streamClosed: boolean;
  completionEmitted: boolean;
}

export interface PendingApproval {
  readonly requestType: CanonicalRequestType;
  readonly detail?: string;
  readonly suggestions?: ReadonlyArray<PermissionUpdate>;
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
}

export interface PendingUserInput {
  readonly questions: ReadonlyArray<UserInputQuestion>;
  readonly answers: Deferred.Deferred<ProviderUserInputAnswers>;
  cancelled: boolean;
  readonly sensitive?: boolean;
}

export interface ToolInFlight {
  readonly itemId: string;
  readonly itemType: CanonicalItemType;
  readonly toolName: string;
  readonly title: string;
  readonly detail?: string;
  readonly input: Record<string, unknown>;
  readonly partialInputJson: string;
  readonly lastEmittedInputFingerprint?: string;
}

/** Bounded subagent hints parsed from an Agent/Task tool call's input. */
export interface ClaudeAgentToolInput {
  readonly requested_model?: string;
  readonly effort?: string;
  readonly prompt?: string;
  readonly subagent_type?: string;
}

export interface ClaudeSessionContext {
  session: ProviderSession;
  readonly sessionEpoch: number;
  readonly promptQueue: Queue.Queue<PromptQueueItem>;
  readonly query: ClaudeQueryRuntime;
  readonly cleanupRemoteWorkspaceBridge?: () => Promise<void>;
  streamFiber: Fiber.Fiber<void, unknown> | undefined;
  readonly startedAt: string;
  basePermissionMode: PermissionMode | undefined;
  allowPermissionBypass?: boolean;
  effectivePermissionMode: PermissionMode | undefined;
  currentApiModelId: string | undefined;
  currentEffort: ClaudeQueryOptions["effort"] | undefined;
  readonly modelCapabilities?: ModelCapabilities;
  currentFastMode: boolean;
  currentThinking: boolean | undefined;
  currentUltracode: boolean;
  resumeSessionId: string | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly resolvedApprovals: Map<ApprovalRequestId, ProviderApprovalDecision>;
  readonly resolvedApprovalSuggestions: Map<ApprovalRequestId, ReadonlyArray<PermissionUpdate>>;
  readonly requestLedger: ClaudeRequestLedger;
  readonly appliedSessionPermissionRequests: Set<ApprovalRequestId>;
  readonly resolvedUserInputs: Map<ApprovalRequestId, ProviderUserInputAnswers>;
  readonly turns: Array<{
    id: TurnId;
    items: Array<unknown>;
  }>;
  readonly inFlightTools: Map<number, ToolInFlight>;
  readonly taskState: ClaudeTaskState;
  lastPlanFingerprint: string | undefined;
  /** Exclusive preparation, not a running turn and never visible to the SDK. */
  preparingTurn?: { cancelled: boolean } | undefined;
  turnState: ClaudeTurnState | undefined;
  /** The turn that ended last; a native prompt suggestion binds to it (Phase 7). */
  lastSettledTurn?: { readonly turnId: TurnId; readonly completed: boolean } | undefined;
  lastKnownContextWindow: number | undefined;
  lastKnownTokenUsage: ThreadTokenUsageSnapshot | undefined;
  lastKnownTokenUsageTurnId?: string;
  lastKnownTokenUsageModel?: string;
  lastAssistantUuid: string | undefined;
  lastInterruptReceipt: ClaudeInterruptReceipt | undefined;
  readonly queuedUserMessageIds: Set<string>;
  lastThreadStartedId: string | undefined;
  readonly seenNativeMessageIds: Set<string>;
  mcpStatuses: Array<McpServerStatusEntry>;
  readonly requiredMcpServerNames: ReadonlySet<string>;
  readonly modernTaskExposure: boolean;
  /** Explicit harness support for native Claude Code child-task events. */
  readonly providerSubagentsSupported: boolean;
  /** Whether the query forwards subagent text; only then does text become a progress summary. */
  readonly forwardSubagentText: boolean;
  /** `AgentInfo.model` by agent type, read best-effort from `initializationResult()`. */
  agentModels: ReadonlyMap<string, string> | undefined;
  /** Agent/Task tool inputs by tool-use ID, waiting for the matching `task_started`. */
  readonly agentToolInputs: Map<string, ClaudeAgentToolInput>;
  readonly mcpControlsEnabled: boolean;
  refreshMcpStatuses: (() => Effect.Effect<void, ProviderAdapterProcessError>) | undefined;
  stopped: boolean;
}

export interface ClaudeAdapterLiveOptions {
  readonly remoteWorkspaceReadinessProbe?: RemoteWorkspaceReadinessProbe;
  readonly harness?: ClaudeHarnessConfig;
  readonly resolveHarness?: (
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ClaudeHarnessConfig, ProviderAdapterError>;
  readonly createQuery?: (input: {
    readonly prompt: AsyncIterable<SDKUserMessage>;
    readonly options: ClaudeQueryOptions;
  }) => ClaudeQueryRuntime;
  /** Defaults to the real `claude --version` probe only when `createQuery` is not injected. */
  readonly probeMcpDelivery?: ClaudeMcpDeliveryProbe;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
}

export interface ClaudeHarnessConfig {
  readonly binaryPath: string;
  /** Explicit qualification of native child events; absent alternate harnesses fail closed. */
  readonly capabilities?: { readonly providerSubagents: boolean };
  /** Fixed-model harness capabilities, isolated from the native Claude catalog. */
  readonly modelCapabilities?: ModelCapabilities;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Highest-priority settings environment protecting an alternate connection from user settings. */
  readonly protectedSettingsEnvironment?: Readonly<Record<string, string>>;
  readonly settingSources?: ReadonlyArray<"user" | "project" | "local">;
  /** Harness-local rollout controls; native Claude settings must not leak into adapters. */
  readonly boundedHookProgress?: boolean;
  readonly forwardSubagentText?: boolean;
}
