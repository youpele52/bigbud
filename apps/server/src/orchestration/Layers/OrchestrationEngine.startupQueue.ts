import type { OrchestrationReadModel, ThreadId } from "@bigbud/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";
import type { BoundedCommandAdmission } from "../../command-admission/CommandAdmission.ts";
import { RuntimeMaintenanceGate } from "../../command-admission/RuntimeMaintenanceGate.ts";
import { ToolUpdateGate } from "../../command-admission/ToolUpdateGate.ts";
import type { makeWorktreeReservations } from "../../git/Layers/WorktreeReservations.ts";
import type { OrchestrationDispatchError } from "../Errors.ts";
import { calculateCommandPayloadDigest } from "../commandDigest.ts";
import { makeOrphanedPendingTurnStartCommand } from "../PendingTurnStart.logic.ts";
import type { CommandEnvelope } from "./OrchestrationEngine.commandEnvelope.ts";
import { enqueueQueuedPromptRecovery } from "./OrchestrationEngine.lifecycleFlush.ts";

/** Flushes durable queues at startup, and again whenever something that held them ends. */
export const recoverQueuedPromptsAtStartup = Effect.fn(
  "OrchestrationEngine.recoverQueuedPromptsAtStartup",
)(function* (input: {
  readonly admission: BoundedCommandAdmission<CommandEnvelope>;
  readonly readModel: () => OrchestrationReadModel;
  readonly worktreeReservations: ReturnType<typeof makeWorktreeReservations>;
  readonly sql: SqlClient.SqlClient;
  /** Only a backend that runs Maintenance may restore its holds; nothing else would end them. */
  readonly restoreToolHolds: boolean;
}) {
  const maintenance = yield* Effect.serviceOption(RuntimeMaintenanceGate);
  const maintenanceHeld = () => Option.isSome(maintenance) && maintenance.value.isClosed();
  const toolUpdates = yield* Effect.serviceOption(ToolUpdateGate);
  if (Option.isSome(toolUpdates) && input.restoreToolHolds)
    yield* toolUpdates.value.restore(input.sql);

  const recover = (threadId: ThreadId, attemptKey?: string) =>
    enqueueQueuedPromptRecovery({
      admission: input.admission,
      readModel: input.readModel(),
      threadId,
      worktreeReservations: input.worktreeReservations,
      ...(Option.isSome(toolUpdates) ? { isProviderHeld: toolUpdates.value.isHeld } : {}),
      ...(attemptKey ? { attemptKey } : {}),
    });
  const recoverAll = (attemptKey?: () => string) =>
    Effect.suspend(() =>
      maintenanceHeld()
        ? Effect.void
        : Effect.forEach(
            input.readModel().threads,
            (thread) => recover(thread.id, attemptKey?.()),
            { discard: true },
          ),
    ).pipe(Effect.ignoreCause({ log: true }));

  for (const thread of input.readModel().threads) {
    // A previous process's turn start is never resumed and may already have reached the
    // provider, so its gate is settled, not resent; the queue then flushes behind it.
    const orphanedStart = makeOrphanedPendingTurnStartCommand({
      thread,
      createdAt: new Date().toISOString(),
    });
    if (orphanedStart) {
      yield* input.admission.offer(
        {
          command: orphanedStart,
          payloadDigest: calculateCommandPayloadDigest(orphanedStart),
          result: yield* Deferred.make<{ sequence: number }, OrchestrationDispatchError>(),
          startedAtMs: Date.now(),
        },
        "internal",
      );
    }
    if (!maintenanceHeld()) yield* recover(thread.id);
  }
  // A restarted runtime on trial holds its queued prompts until admission reopens (WP-4D).
  if (Option.isSome(maintenance)) maintenance.value.onReopen(recoverAll());
  // Prompts that waited for a tool update are sent when the update ends, however it ended.
  if (Option.isSome(toolUpdates))
    toolUpdates.value.onRelease(recoverAll(() => `tool-update-${Date.now()}`));
});
