import { Cause, Effect } from "effect";

const FIRST_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60_000;

/**
 * Runs the startup usage backfills until they succeed. New projection baselines wait for them, so
 * giving up after one failure would block cleanup and event-log trimming until a restart.
 */
export const runUsageBackfillWithRetry = <E, R>(backfill: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    let delayMs = FIRST_RETRY_DELAY_MS;
    for (;;) {
      const exit = yield* Effect.exit(backfill);
      if (exit._tag === "Success") return;
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
      yield* Effect.logWarning("usage contribution backfill failed", {
        cause: Cause.pretty(exit.cause),
        retryInMs: delayMs,
      });
      yield* Effect.sleep(delayMs);
      delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS);
    }
  });
