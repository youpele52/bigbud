/**
 * Spaces out verification after replay mismatches. A mismatch against the same source baseline
 * repeats until the code or the source changes, and each attempt replays every event since the
 * source, so retrying at a fixed interval keeps the server busy for nothing.
 *
 * @module ProjectionPipeline.baseline.mismatchBackoff
 */
import { Clock, Effect } from "effect";

import { PersistenceSqlError } from "../../persistence/Errors.ts";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export const PROJECTION_BASELINE_MISMATCH_BACKOFF_MS = [
  15 * MINUTE_MS,
  HOUR_MS,
  6 * HOUR_MS,
  24 * HOUR_MS,
] as const;

const PROJECTION_BASELINE_MISMATCH_BACKOFF_OPERATION =
  "ProjectionPipeline.ensureBaseline:mismatchBackoff";

/** In-memory, so a restart (which may bring fixed code) retries at once. */
export function makeBaselineMismatchBackoff() {
  let mismatches: {
    readonly sourceBaselineId: number | null;
    readonly count: number;
    readonly nextAttemptAt: number;
  } | null = null;

  /** Fails while waiting. A different source baseline clears the wait. */
  const assertReady = Effect.fn("assertBaselineMismatchBackoff")(function* (
    sourceBaselineId: number | null,
  ) {
    if (mismatches === null) return;
    if (mismatches.sourceBaselineId !== sourceBaselineId) {
      mismatches = null;
      return;
    }
    if ((yield* Clock.currentTimeMillis) >= mismatches.nextAttemptAt) return;
    return yield* new PersistenceSqlError({
      operation: PROJECTION_BASELINE_MISMATCH_BACKOFF_OPERATION,
      detail:
        `replay did not match the live projections ${mismatches.count} time(s); ` +
        `next attempt at ${new Date(mismatches.nextAttemptAt).toISOString()}`,
    });
  });

  const recordMismatch = Effect.fn("recordBaselineMismatch")(function* (
    sourceBaselineId: number | null,
  ) {
    const count =
      mismatches?.sourceBaselineId === sourceBaselineId ? (mismatches?.count ?? 0) + 1 : 1;
    const delays = PROJECTION_BASELINE_MISMATCH_BACKOFF_MS;
    const delay = delays[Math.min(count, delays.length) - 1]!;
    mismatches = {
      sourceBaselineId,
      count,
      nextAttemptAt: (yield* Clock.currentTimeMillis) + delay,
    };
  });

  return { assertReady, recordMismatch };
}
