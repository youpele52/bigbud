import { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
/**
 * ProviderSessionRuntimeRepository - Repository interface for provider runtime sessions.
 *
 * Owns persistence operations for provider runtime metadata and resume cursors.
 *
 * @module ProviderSessionRuntimeRepository
 */
import {
  ExecutionTargetId,
  IsoDateTime,
  ProviderSessionRuntimeStatus,
  RuntimeMode,
  ThreadId,
} from "@bigbud/contracts";
import { Option, Schema, Context } from "effect";
import type { Effect } from "effect";

import type { ProviderSessionRuntimeRepositoryError } from "../Errors.ts";

export const ProviderSessionRuntime = Schema.Struct({
  threadId: ThreadId,
  providerName: Schema.String,
  adapterKey: Schema.String,
  providerRuntimeExecutionTargetId: ExecutionTargetId,
  workspaceExecutionTargetId: ExecutionTargetId,
  executionTargetId: ExecutionTargetId,
  runtimeMode: RuntimeMode,
  providerModeSelection: Schema.optional(Schema.NullOr(ProviderModeSelection)),
  status: ProviderSessionRuntimeStatus,
  lastSeenAt: IsoDateTime,
  resumeCursor: Schema.NullOr(Schema.Unknown),
  runtimePayload: Schema.NullOr(Schema.Unknown),
});
export type ProviderSessionRuntime = typeof ProviderSessionRuntime.Type;

export const GetProviderSessionRuntimeInput = Schema.Struct({ threadId: ThreadId });
export type GetProviderSessionRuntimeInput = typeof GetProviderSessionRuntimeInput.Type;

export const DeleteProviderSessionRuntimeInput = Schema.Struct({ threadId: ThreadId });
export type DeleteProviderSessionRuntimeInput = typeof DeleteProviderSessionRuntimeInput.Type;

export interface ProviderSessionRuntimeListCursor {
  readonly lastSeenAt: string;
  readonly threadId: ThreadId;
}

export interface ProviderSessionRuntimeListInput {
  /** `all` preserves the existing unbounded administrative read. */
  readonly mode?: "all" | "hot" | "audit";
  /** Lower bound used by the hot reconciliation read. */
  readonly recentSince?: string;
  /** Maximum rows returned by bounded reconciliation reads. */
  readonly limit?: number;
  /** Stable cursor used by the slow safety audit. */
  readonly cursor?: ProviderSessionRuntimeListCursor | null;
}

/**
 * ProviderSessionRuntimeRepositoryShape - Service API for provider runtime records.
 */
export interface ProviderRuntimeReconcileInput {
  /** Threads with a live adapter session in this process. Never changed. */
  readonly liveThreadIds: ReadonlyArray<string>;
  /** Providers whose session listing failed or timed out. Their rows are left as they are. */
  readonly unavailableProviders: ReadonlyArray<string>;
  /** Taken before listing sessions; only rows last written earlier are changed. */
  readonly observedBefore: string;
  readonly reconciledAt: string;
  /** Limits the pass to these threads (a turn that ended); every thread when absent. */
  readonly threadIds?: ReadonlyArray<string>;
}

export interface ProviderSessionRuntimeRepositoryShape {
  readonly recordCodexCompaction?: (
    input: import("../../provider/Services/ProviderCompaction.ts").CodexCompactionConfirmation,
  ) => Effect.Effect<boolean, ProviderSessionRuntimeRepositoryError>;
  readonly storeInspectionTerminal?: (
    threadId: ThreadId,
    record: unknown,
    eventId: string,
    epoch: number,
    nativeThreadId: string,
  ) => Effect.Effect<boolean, ProviderSessionRuntimeRepositoryError>;
  readonly acknowledgeInspectionTerminal?: (
    threadId: ThreadId,
    eventId: string,
    consumer: string,
  ) => Effect.Effect<void, ProviderSessionRuntimeRepositoryError>;
  readonly listInspectionTerminals?: (
    after?: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly record: unknown }>,
    ProviderSessionRuntimeRepositoryError
  >;
  /** Atomically changes only the reserved Codex rewind marker, fenced by operation identity. */
  readonly setCodexRewind?: (
    threadId: ThreadId,
    marker: unknown | null,
    operationId: string,
  ) => Effect.Effect<boolean, ProviderSessionRuntimeRepositoryError>;
  /**
   * Mark `starting`/`running` rows with no live adapter session `stopped`, keeping the resume
   * cursor, and remove their provider leases. Returns how many rows changed.
   */
  readonly reconcileStale?: (
    input: ProviderRuntimeReconcileInput,
  ) => Effect.Effect<number, ProviderSessionRuntimeRepositoryError>;
  /**
   * Insert or replace a provider runtime row.
   *
   * Upserts by canonical `threadId`, including JSON payload/cursor fields.
   */
  readonly upsert: (
    runtime: ProviderSessionRuntime,
  ) => Effect.Effect<void, ProviderSessionRuntimeRepositoryError>;

  /**
   * Read provider runtime state by canonical thread id.
   */
  readonly getByThreadId: (
    input: GetProviderSessionRuntimeInput,
  ) => Effect.Effect<Option.Option<ProviderSessionRuntime>, ProviderSessionRuntimeRepositoryError>;

  /**
   * List all provider runtime rows.
   *
   * Returned in ascending last-seen order.
   */
  readonly list: (
    input?: ProviderSessionRuntimeListInput,
  ) => Effect.Effect<ReadonlyArray<ProviderSessionRuntime>, ProviderSessionRuntimeRepositoryError>;

  /**
   * Delete provider runtime state by canonical thread id.
   */
  readonly deleteByThreadId: (
    input: DeleteProviderSessionRuntimeInput,
  ) => Effect.Effect<void, ProviderSessionRuntimeRepositoryError>;
}

/**
 * ProviderSessionRuntimeRepository - Service tag for provider runtime persistence.
 */
export class ProviderSessionRuntimeRepository extends Context.Service<
  ProviderSessionRuntimeRepository,
  ProviderSessionRuntimeRepositoryShape
>()("t3/persistence/Services/ProviderSessionRuntime/ProviderSessionRuntimeRepository") {}
