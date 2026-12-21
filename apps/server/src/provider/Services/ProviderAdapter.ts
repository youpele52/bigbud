/**
 * ProviderAdapter - Provider-specific runtime adapter contract.
 *
 * Defines the provider-native session/protocol operations that `ProviderService`
 * routes to after resolving the target provider. Implementations should focus
 * on provider behavior only and avoid cross-provider orchestration concerns.
 *
 * @module ProviderAdapter
 */
import type {
  ApprovalRequestId,
  ProviderApprovalDecision,
  ProviderKind,
  ProviderUserInputAnswers,
  ProviderRuntimeEvent,
  McpServerStatusEntry,
  ProviderSendTurnInput,
  ModelSelection,
  ProviderSession,
  ProviderSessionStartInput,
  ThreadId,
  ProviderTurnStartResult,
  TurnId,
} from "@bigbud/contracts";
import type { Effect } from "effect";
import type { Stream } from "effect";
import type { ProviderServiceShape } from "./ProviderService.ts";
import type { ProviderSubagentCapability } from "../providerSubagents.capabilities.ts";
import type { InspectionConfirmation } from "./ProviderInspectionTerminal.ts";
import type {
  ProviderExactRewindInput,
  ProviderPreparedRewind,
  ProviderTurnInspection,
} from "./ProviderRewind.ts";

export interface ProviderMcpOperations<TError> {
  readonly reloadAll?: (
    threadId: ThreadId,
    sessionEpoch: number,
  ) => Effect.Effect<
    import("@bigbud/contracts/server/providerControls").ProviderControlsSnapshot,
    TError
  >;
  readonly refresh: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<McpServerStatusEntry>, TError>;
  readonly reconnect: (threadId: ThreadId, serverName: string) => Effect.Effect<void, TError>;
  readonly toggle: (
    threadId: ThreadId,
    serverName: string,
    enabled: boolean,
  ) => Effect.Effect<void, TError>;
  readonly replace: (
    threadId: ThreadId,
    servers: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<void, TError>;
}

/** Same literals the provider snapshot publishes to clients. */
export type ProviderSessionModelSwitchMode =
  import("@bigbud/contracts/server/server.providers.ts").ServerProviderSessionModelSwitch;
export type ProviderSessionRecoveryMode =
  | "reinitialize"
  | "resume-restart"
  | "fresh-restart"
  | "unsupported";
export type ProviderConversationRewindMode = "transcript-and-files" | "files-only" | "unsupported";
export type ProviderConversationForkMode = "native" | "resume-copy" | "unsupported";
export interface ProviderTurnControlCapabilities {
  readonly nativeSteer: boolean;
  readonly interruptTarget: "exact-turn" | "current-session";
  readonly activeTurnInspection: "authoritative" | "best-effort" | "unavailable";
  readonly continuation: boolean;
}

export interface ProviderAdapterCapabilities {
  /** Explicit durable job hook; not inferred from generic workload support or public availability. */
  readonly durableLearningReview?: boolean;
  readonly supportsAttachments?: boolean;
  /**
   * Declares whether changing the model on an existing session is supported.
   */
  readonly sessionModelSwitch: ProviderSessionModelSwitchMode;
  /** Declares how a broken transport can recover without duplicating a session. */
  readonly sessionRecovery?: ProviderSessionRecoveryMode;
  /** Declares whether conversation rewind affects transcript state, files, or neither. */
  readonly conversationRewind?: ProviderConversationRewindMode;
  /** Declares whether the provider can create an isolated conversation fork. */
  readonly conversationFork?: ProviderConversationForkMode;
  /** Declares whether the provider can steer the current turn without starting one. */
  readonly supportsSteer?: boolean;
  /** Structured execution strengths used by the provider-neutral turn controller. */
  readonly turnControl?: ProviderTurnControlCapabilities;
  /**
   * Native subagent support. Every production adapter must set its
   * `PROVIDER_SUBAGENT_CAPABILITIES` entry (enforced by the conformance test).
   */
  readonly subagents?: ProviderSubagentCapability;
  /**
   * The provider emits its own `turn.prompt-suggestion` after a settled turn. Without it,
   * bigbud generates one with the thread's model when the user allows it (Phase 7).
   */
  readonly nativePromptSuggestions?: boolean;
}

export interface ProviderThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<unknown>;
}

export interface ProviderThreadSnapshot {
  readonly threadId: ThreadId;
  readonly turns: ReadonlyArray<ProviderThreadTurnSnapshot>;
}

/** A running subagent named by thread Stop; `background` children may outlive the turn. */
export interface ProviderThreadSubagentRef {
  readonly nativeId: string;
  readonly background: boolean;
}

export interface ProviderAdapterShape<TError> {
  /**
   * Provider kind implemented by this adapter.
   */
  readonly provider: ProviderKind;
  readonly capabilities: ProviderAdapterCapabilities;
  /** Provider-neutral MCP controls; omitted when the provider cannot support them. */
  readonly mcp?: ProviderMcpOperations<TError>;
  readonly controls?: (
    input: import("@bigbud/contracts/server/providerControls").ProviderControlsInput,
  ) => Effect.Effect<
    import("@bigbud/contracts/server/providerControls").ProviderControlsSnapshot,
    TError
  >;
  /** `false` verifies live proof without mutation; `true` acknowledges its durable storage. */
  readonly confirmCompaction?: (
    input: import("./ProviderCompaction.ts").CodexCompactionConfirmation,
    persisted: boolean,
  ) => Effect.Effect<boolean, TError>;
  /** Isolated durable job path; production workload availability remains separately gated. */
  readonly runBackgroundReview?: (
    input: Parameters<ProviderServiceShape["runBackgroundReview"]>[0],
  ) => Effect.Effect<string, TError>;

  /** One no-native-tools structured decision, implemented only by qualified adapters. */
  readonly runMaintenanceDecision?: (input: {
    readonly repairJobId: string;
    readonly modelSelection: ModelSelection;
    readonly prompt: string;
  }) => Effect.Effect<string, TError>;

  /**
   * Start a provider-backed session.
   */
  readonly startSession: (
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ProviderSession, TError>;

  /**
   * Send a turn to an active provider session.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  /**
   * Interrupt an active turn.
   */
  readonly interruptTurn: (threadId: ThreadId, turnId?: TurnId) => Effect.Effect<void, TError>;

  /** Add instructions to the current turn without interrupting it. */
  readonly steerTurn?: (
    threadId: ThreadId,
    input: string,
    turnId?: TurnId,
  ) => Effect.Effect<void, TError>;

  /**
   * Stop one running provider subagent by its native task ID. Present only when
   * `capabilities.subagents.stop` is declared; Stop-all is `interruptTurn`.
   */
  readonly stopSubagent?: (threadId: ThreadId, nativeTaskId: string) => Effect.Effect<void, TError>;

  /**
   * Thread Stop: stop listed running subagents that `interruptTurn` does not end, such as
   * detached background runs. Omit it when the interrupt already ends every child.
   */
  readonly stopThreadSubagents?: (
    threadId: ThreadId,
    subagents: ReadonlyArray<ProviderThreadSubagentRef>,
  ) => Effect.Effect<void, TError>;

  /** Authoritative provider-native inspection, or `unavailable` when unsupported. */
  readonly inspectActiveTurn: (
    threadId: ThreadId,
    turnId: TurnId,
  ) => Effect.Effect<ProviderTurnInspection, TError>;
  /** Acknowledge reconciliation of a previously inspected terminal turn in this exact process. */
  readonly confirmInspectedTurn?: (
    threadId: ThreadId,
    turnId: TurnId,
    sessionEpoch: number,
    status: "completed" | "failed",
    publication?: ProviderRuntimeEvent,
  ) => Effect.Effect<InspectionConfirmation, TError>;

  /**
   * Respond to an interactive approval request.
   */
  readonly respondToRequest: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, TError>;

  /**
   * Respond to a structured user-input request.
   */
  readonly respondToUserInput: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, TError>;

  /**
   * Stop one provider session.
   */
  readonly stopSession: (threadId: ThreadId) => Effect.Effect<void, TError>;

  /**
   * Thread deletion: remove the provider's native session data for a stopped session, read from
   * its persisted resume cursor. Must never fail; failures are logged.
   */
  readonly deleteNativeSession?: (input: {
    readonly threadId: ThreadId;
    readonly resumeCursor: unknown;
  }) => Effect.Effect<void>;

  /**
   * List currently active provider sessions for this adapter.
   */
  /** Return undefined for a session requiring the existing resume/restart path. */
  readonly setProviderModes?: (
    session: ProviderSession,
    modes: Pick<ProviderSessionStartInput, "runtimeMode" | "providerModeSelection"> &
      Pick<ProviderSendTurnInput, "interactionMode">,
  ) => Effect.Effect<ProviderSession | undefined, TError>;
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /**
   * Check whether this adapter owns an active session id.
   */
  readonly hasSession: (threadId: ThreadId) => Effect.Effect<boolean>;

  /**
   * Read a provider thread snapshot.
   */
  readonly readThread: (threadId: ThreadId) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Roll back a provider thread by N turns.
   */
  readonly rollbackThread: (
    threadId: ThreadId,
    numTurns: number,
  ) => Effect.Effect<ProviderThreadSnapshot, TError>;

  readonly prepareRewind?: (input: ProviderExactRewindInput) => Effect.Effect<
    {
      readonly nativeThreadId: string;
      readonly runtimeVersion: string;
      readonly nativeTurnIds?: ReadonlyArray<TurnId>;
    },
    TError
  >;
  readonly revertThread?: (input: ProviderPreparedRewind) => Effect.Effect<void, TError>;
  readonly verifyRewind?: (input: ProviderPreparedRewind) => Effect.Effect<void, TError>;

  /**
   * Stop all sessions owned by this adapter.
   */
  readonly stopAll: () => Effect.Effect<void, TError>;

  /**
   * Canonical runtime event stream emitted by this adapter.
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
}
