import { Effect, Semaphore } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type {
  AssignmentSlot,
  makeThreadAssignmentSlots,
} from "../orchestration-tools/ThreadAssignmentSlots.ts";

type Slots = Effect.Success<typeof makeThreadAssignmentSlots>;
interface Running {
  workerId: string;
  abort: AbortController;
  stopped: Promise<void>;
}

// One cancellation target per durable assignment, not per thread. Startup and the
// command reactor share the local SQL owner; another backend cannot cancel this job.
function registry() {
  return {
    running: new Map<string, Running>(),
    drain: Semaphore.makeUnsafe(1),
    jobs: Semaphore.makeUnsafe(2),
  };
}
const owners = new WeakMap<SqlClient.SqlClient, ReturnType<typeof registry>>();
export function workerLifecycle(sql: SqlClient.SqlClient, slots: Slots) {
  const owner = owners.get(sql) ?? registry();
  owners.set(sql, owner);
  const drain = (backendId: string) =>
    owner.drain.withPermits(1)(
      slots.drainCancellations(backendId, ({ assignmentId, workerId }) =>
        Effect.gen(function* () {
          const live = owner.running.get(assignmentId);
          // Disposable processes never survive a backend restart. An absent worker
          // is already stopped. Never interrupt another activity on its report thread.
          if (!live) return;
          if (live.workerId !== workerId)
            return yield* Effect.fail(new Error("Worker cancellation identity mismatch."));
          live.abort.abort();
          yield* Effect.promise(() => live.stopped).pipe(
            Effect.timeout("2 seconds"),
            Effect.mapError(() => new Error("Worker shutdown not acknowledged.")),
          );
        }),
      ),
    );
  const run = (
    backendId: string,
    slot: AssignmentSlot,
    check: Effect.Effect<void, Error>,
    launch: (signal: AbortSignal) => Promise<string>,
  ) =>
    owner.jobs.withPermits(1)(
      Effect.gen(function* () {
        yield* check;
        if (!(yield* slots.startWorker(slot))) return null;
        const process = Effect.tryPromise(async (signal) => {
          const abort = new AbortController();
          const done = Promise.withResolvers<void>();
          owner.running.set(slot.assignmentId, {
            workerId: slot.workerId,
            abort,
            stopped: done.promise,
          });
          try {
            return await launch(AbortSignal.any([signal, abort.signal]));
          } finally {
            owner.running.delete(slot.assignmentId);
            done.resolve();
          }
        });
        const monitor = Effect.forever(
          Effect.sleep("250 millis").pipe(Effect.andThen(drain(backendId)), Effect.andThen(check)),
        );
        return yield* Effect.raceFirst(process, monitor).pipe(
          Effect.timeout("45 seconds"),
          Effect.ensuring(Effect.ignore(drain(backendId))),
        );
      }),
    );
  return { run, drain };
}
