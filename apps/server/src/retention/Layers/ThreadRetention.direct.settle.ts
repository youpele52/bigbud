import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Duration, Effect, Ref } from "effect";

import { waitForReadModelCondition } from "../../orchestration/Layers/readModelSettle.ts";
import {
  getOrchestrationThread,
  type OrchestrationEngineShape,
} from "../../orchestration/Services/OrchestrationEngine.ts";
import type {
  ThreadRetentionRepositoryShape,
  ThreadRetentionRunItem,
} from "../../persistence/Services/ThreadRetentionRepository.ts";

export function settleRetentionDelete(input: {
  readonly threadId: ThreadId;
  readonly orchestration: OrchestrationEngineShape;
  readonly timeoutMs: number;
}) {
  return Effect.gen(function* () {
    const seenPending = yield* Ref.make(false);
    return yield* waitForReadModelCondition({
      check: getOrchestrationThread(input.orchestration, input.threadId).pipe(
        Effect.flatMap((thread) =>
          Effect.gen(function* () {
            if (!thread || thread.deletedAt !== null) {
              return { done: true as const, value: "deleted" as const };
            }
            if (thread.deletingAt !== null) {
              yield* Ref.set(seenPending, true);
              return { done: false as const };
            }
            if (yield* Ref.get(seenPending)) {
              return { done: true as const, value: "skipped" as const };
            }
            return { done: false as const };
          }),
        ),
      ),
      events: input.orchestration.streamDomainEvents,
      timeout: Duration.millis(input.timeoutMs),
      onTimeout: "pending" as const,
    });
  });
}

/**
 * Runs `execute` unless the item was dispatched by an earlier pass and is still being cleaned up; that
 * counts as pending (`true`). Its status was saved together with the accepted command, so
 * dispatching and waiting again gains nothing; the deferred run checks it on the next pass.
 */
export const skipDispatchedPendingCleanup = <E, R>(
  readCleanupState: ThreadRetentionRepositoryShape["readCleanupState"],
  execute: (item: ThreadRetentionRunItem) => Effect.Effect<boolean, E, R>,
) =>
  Effect.fnUntraced(function* (item: ThreadRetentionRunItem) {
    if (item.status !== "selected") {
      const state = yield* readCleanupState(item.deletionCommandId);
      if (state === "pending") return true;
    }
    return yield* execute(item);
  });

export const settleRetentionCleanup = Effect.fn("ThreadRetention.settleCleanup")(function* (input: {
  readonly commandId: string;
  readonly repository: Pick<ThreadRetentionRepositoryShape, "readCleanupState">;
  readonly timeoutMs: number;
}) {
  const deadline = Date.now() + input.timeoutMs;
  for (;;) {
    const state = yield* input.repository.readCleanupState(input.commandId);
    if (state !== "pending" || Date.now() >= deadline) return state;
    yield* Effect.sleep(Duration.millis(Math.min(2_000, Math.max(1, deadline - Date.now()))));
  }
});
