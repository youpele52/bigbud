/**
 * ProviderService - Service interface for provider sessions, turns, and checkpoints.
 *
 * Acts as the cross-provider facade used by transports (WebSocket/RPC). It
 * resolves provider adapters through `ProviderAdapterRegistry`, routes
 * session-scoped calls via `ProviderSessionDirectory`, and exposes one unified
 * provider event stream to callers.
 *
 * Uses Effect `Context.Service` for dependency injection and returns typed
 * domain errors for validation, session, codex, and checkpoint workflows.
 *
 * @module ProviderService
 */
import type {
  ExecutionTargetId,
  ModelSelection,
  ProviderInterruptTurnInput,
  ProviderKind,
  ProviderRespondToRequestInput,
  ProviderRespondToUserInputInput,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderStopSessionInput,
  ThreadId,
  ProviderTurnStartResult,
} from "@bigbud/contracts";
import type {
  ProviderTurnInspectionState,
  ProviderTurnLiveness,
} from "@bigbud/contracts/orchestration/providerTurnLiveness";
import type { ProviderStopSubagentInput } from "@bigbud/contracts/server/subagents";
import { Context } from "effect";
import type { Effect, Stream } from "effect";

import type { ProviderServiceError } from "../Errors.ts";
import type { ProviderAdapterCapabilities, ProviderThreadSubagentRef } from "./ProviderAdapter.ts";
import type {
  ProviderSessionRuntimeListCursor,
  ProviderSessionRuntimeListInput,
} from "../../persistence/Services/ProviderSessionRuntime.ts";
import type { ProviderExactRewindInput, ProviderTurnInspection } from "./ProviderRewind.ts";
import type {
  InspectionTerminal,
  InspectionTerminalConsumer,
  InspectionConfirmation,
} from "./ProviderInspectionTerminal.ts";

export interface ProviderSessionDiscoveryDiagnostic {
  readonly provider: ProviderKind | null;
  readonly source: "adapter" | "directory";
  readonly kind: "timeout" | "error";
  readonly detail: string;
}

export interface ProviderSessionDiscoveryResult {
  readonly sessions: ReadonlyArray<ProviderSession>;
  readonly availableProviders: ReadonlySet<ProviderKind>;
  readonly unavailableProviders: ReadonlySet<ProviderKind>;
  readonly directoryAvailable: boolean;
  readonly diagnostics: ReadonlyArray<ProviderSessionDiscoveryDiagnostic>;
  /** Cursor returned by a bounded directory safety-audit page. */
  readonly directoryCursor?: ProviderSessionRuntimeListCursor | null;
  /** Thread ids observed in the bounded persisted-directory page. */
  readonly directoryThreadIds?: ReadonlyArray<ThreadId>;
}

export type ProviderSessionReconciliationOptions = Pick<
  ProviderSessionRuntimeListInput,
  "recentSince" | "limit" | "cursor"
> & {
  readonly directoryMode?: "all" | "hot" | "audit";
  readonly includeAdapters?: boolean;
};

/**
 * ProviderServiceShape - Service API for provider session and turn orchestration.
 */
export interface ProviderServiceShape {
  readonly providerControls?: (
    input: import("@bigbud/contracts/server/providerControls").ProviderControlsInput,
  ) => Effect.Effect<
    import("@bigbud/contracts/server/providerControls").ProviderControlsSnapshot,
    ProviderServiceError
  >;
  readonly recordInspectionTerminal?: (
    terminal: ProviderRuntimeEvent,
    items: ReadonlyArray<ProviderRuntimeEvent>,
  ) => Effect.Effect<void, ProviderServiceError>;
  readonly listInspectionTerminals?: () => Effect.Effect<
    ReadonlyArray<InspectionTerminal>,
    ProviderServiceError
  >;
  readonly publishInspectionTerminal?: (
    record: InspectionTerminal,
  ) => Effect.Effect<void, ProviderServiceError>;
  readonly acknowledgeInspectionTerminal?: (
    event: ProviderRuntimeEvent,
    consumer: InspectionTerminalConsumer,
  ) => Effect.Effect<void, ProviderServiceError>;
  readonly inspectionTerminalReady?: (
    event: ProviderRuntimeEvent,
  ) => Effect.Effect<boolean, ProviderServiceError>;
  /** Isolated, non-interactive review. Its owner holds the durable activity lease. */
  readonly runBackgroundReview: (input: {
    readonly ownerThreadId: ThreadId;
    readonly jobId: string;
    readonly modelSelection: ModelSelection;
    readonly cwd: string;
    readonly providerRuntimeExecutionTargetId?: ExecutionTargetId | undefined;
    readonly workspaceExecutionTargetId?: ExecutionTargetId | undefined;
    readonly input: string;
  }) => Effect.Effect<string, ProviderServiceError>;

  /** One bounded structured decision with native tools/settings disabled. */
  readonly runMaintenanceDecision?: (input: {
    readonly repairJobId: string;
    readonly modelSelection: ModelSelection;
    readonly prompt: string;
  }) => Effect.Effect<string, ProviderServiceError>;
  readonly supportsMaintenanceDecision?: (provider: ProviderKind) => Effect.Effect<boolean>;

  /**
   * Start a provider session.
   */
  readonly startSession: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ProviderSession, ProviderServiceError>;

  /**
   * Start a provider session without automatically reusing persisted resume state.
   */
  readonly startSessionFresh: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ProviderSession, ProviderServiceError>;

  /**
   * Send a provider turn.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
  ) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;

  /**
   * Interrupt a running provider turn.
   */
  readonly interruptTurn: (
    input: ProviderInterruptTurnInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  readonly steerTurn?: (input: {
    readonly threadId: ThreadId;
    readonly input: string;
    readonly turnId?: import("@bigbud/contracts").TurnId;
    readonly sessionEpoch?: number;
  }) => Effect.Effect<void, ProviderServiceError>;

  /** Stop one running provider subagent (D3); Stop-all is `interruptTurn`. */
  readonly stopSubagent?: (
    input: ProviderStopSubagentInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Thread Stop's subagent cascade for the live session only: the adapter's
   * `stopThreadSubagents`, else per-subagent Stop when supported, else nothing.
   */
  readonly stopThreadSubagents?: (input: {
    readonly threadId: ThreadId;
    readonly subagents: ReadonlyArray<ProviderThreadSubagentRef>;
  }) => Effect.Effect<void, ProviderServiceError>;

  readonly inspectActiveTurn: (input: {
    readonly threadId: ThreadId;
    readonly turnId: import("@bigbud/contracts").TurnId;
    readonly sessionEpoch: number;
  }) => Effect.Effect<ProviderTurnInspection, ProviderServiceError>;
  readonly confirmInspectedTurn?: (input: {
    readonly threadId: ThreadId;
    readonly turnId: import("@bigbud/contracts").TurnId;
    readonly sessionEpoch: number;
    readonly status: "completed" | "failed";
    readonly publication?: ProviderRuntimeEvent;
  }) => Effect.Effect<InspectionConfirmation, ProviderServiceError>;

  readonly listActiveTurnLiveness: () => Effect.Effect<ReadonlyArray<ProviderTurnLiveness>>;

  readonly recordTurnInspection: (input: {
    readonly threadId: ThreadId;
    readonly turnId: import("@bigbud/contracts").TurnId;
    readonly sessionEpoch: number;
    readonly observedAt: string;
    readonly status: ProviderTurnInspectionState;
    readonly failed: boolean;
  }) => Effect.Effect<void>;

  readonly claimTurnTerminal: (input: {
    readonly threadId: ThreadId;
    readonly turnId: import("@bigbud/contracts").TurnId;
    readonly provider: ProviderKind;
    readonly sessionEpoch: number;
    readonly terminalAt: string;
  }) => Effect.Effect<boolean>;

  /**
   * Respond to a provider approval request.
   */
  readonly respondToRequest: (
    input: ProviderRespondToRequestInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Respond to a provider structured user-input request.
   */
  readonly respondToUserInput: (
    input: ProviderRespondToUserInputInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop a provider session.
   */
  readonly stopSession: (
    input: ProviderStopSessionInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /** Thread deletion: removes the thread's native session data when its adapter supports it. */
  readonly deleteNativeSession?: (input: { readonly threadId: ThreadId }) => Effect.Effect<void>;

  /**
   * List active provider sessions.
   *
   * Aggregates runtime session lists from all registered adapters.
   */
  /** Return undefined for a session requiring the existing resume/restart path. */
  readonly setProviderModes?: (
    session: ProviderSession,
    modes: Pick<ProviderSessionStartInput, "runtimeMode" | "providerModeSelection"> &
      Pick<ProviderSendTurnInput, "interactionMode">,
  ) => Effect.Effect<ProviderSession | undefined, ProviderServiceError>;
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /** Failure-isolated provider discovery used only by reconciliation. */
  readonly listSessionsForReconciliation: (
    options?: ProviderSessionReconciliationOptions,
  ) => Effect.Effect<ProviderSessionDiscoveryResult>;

  /**
   * Read static capabilities for a provider adapter.
   */
  readonly getCapabilities: (
    provider: ProviderKind,
  ) => Effect.Effect<ProviderAdapterCapabilities, ProviderServiceError>;

  /**
   * Roll back provider conversation state by a number of turns.
   */
  readonly rollbackConversation: (input: {
    readonly threadId: ThreadId;
    readonly numTurns: number;
  }) => Effect.Effect<void, ProviderServiceError>;

  /** The lease covers native mutation, files, and confirmed canonical publication. */
  readonly rewindConversation?: <E, R>(
    input: ProviderExactRewindInput,
    completion: {
      readonly preflight: Effect.Effect<void, E, R>;
      readonly restoreFiles: Effect.Effect<void, E, R>;
      readonly completeCanonical: Effect.Effect<void, E, R>;
    },
  ) => Effect.Effect<void, ProviderServiceError | E, R>;

  /**
   * Canonical provider runtime event stream.
   *
   * Fan-out is owned by ProviderService (not by a standalone event-bus service).
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
}

/**
 * ProviderService - Service tag for provider orchestration.
 */
export class ProviderService extends Context.Service<ProviderService, ProviderServiceShape>()(
  "t3/provider/Services/ProviderService",
) {}
