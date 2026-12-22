import { Cause, Effect, Exit, Option, Semaphore } from "effect";

import { type ProjectionRepositoryError } from "../../persistence/Errors.ts";
import { increment, threadRetentionCompactionRows } from "../../observability/Metrics.ts";
import type { OrchestrationEventStoreShape } from "../../persistence/Services/OrchestrationEventStore.ts";
import { PROJECTION_REPLAY_VERSION } from "../../persistence/ProjectionBaselineRows.ts";
import type {
  ProjectionBaseline,
  ProjectionBaselineRepositoryShape,
} from "../../persistence/Services/ProjectionBaselines.ts";
import { makeBaselineMismatchBackoff } from "./ProjectionPipeline.baseline.mismatchBackoff.ts";

/** `verification_detail` of a baseline accepted from live data instead of by replay. */
export const PROJECTION_BASELINE_SEALED_DETAIL = "sealed";

export function makeProjectionBaselineOperations(input: {
  readonly eventStore: OrchestrationEventStoreShape;
  readonly baselines: ProjectionBaselineRepositoryShape;
  readonly projectorNames: ReadonlyArray<string>;
  readonly verifyCandidate: (
    candidate: ProjectionBaseline,
    source: Option.Option<ProjectionBaseline>,
  ) => Effect.Effect<boolean, ProjectionRepositoryError>;
}) {
  const mismatchBackoff = makeBaselineMismatchBackoff();

  const reject = (candidate: ProjectionBaseline, detail: string) =>
    Effect.uninterruptible(
      Effect.exit(input.baselines.markRejected(candidate.baselineId, detail)).pipe(
        Effect.flatMap((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : Effect.logWarning("projection baseline candidate cleanup failed", {
                candidateId: candidate.baselineId,
                sequence: candidate.sequence,
                cleanup: "reject",
                cause: exit.cause,
              }),
        ),
      ),
    );

  const verify = Effect.fn("verifyProjectionBaseline")(function* (
    candidate: ProjectionBaseline,
  ): Effect.fn.Return<boolean, ProjectionRepositoryError, never> {
    if (candidate.verificationStatus === "verified") return true;
    let sealed = false;
    let previousReplayVersion: number | null = null;
    const verificationExit = yield* Effect.exit(
      Effect.gen(function* () {
        // Compare sequences first; only a candidate that can still win loads the full source.
        const previousSequence = yield* input.baselines.latestVerifiedSequence();
        if (Option.isSome(previousSequence) && previousSequence.value >= candidate.sequence) {
          return false;
        }
        const previousOption = yield* input.baselines.latestVerified();
        const previous = Option.getOrUndefined(previousOption);
        if (previous && previous.sequence >= candidate.sequence) return false;
        // Live rows keep what older projection rules wrote, so a baseline of another version can
        // never be replayed into them. Start afresh from the candidate instead, once it is shown
        // to restore exactly: used as its own source, it is restored and hashed with no replay.
        previousReplayVersion = previous?.replayVersion ?? null;
        sealed = previousReplayVersion !== PROJECTION_REPLAY_VERSION;
        const matches = yield* input.verifyCandidate(
          candidate,
          sealed ? Option.some(candidate) : previousOption,
        );
        // Only a real comparison counts, not the "no longer newer" results above.
        if (!matches) yield* mismatchBackoff.recordMismatch(previous?.baselineId ?? null);
        return matches;
      }),
    );
    if (Exit.isFailure(verificationExit)) {
      if (Cause.hasInterruptsOnly(verificationExit.cause)) {
        return yield* Effect.failCause(verificationExit.cause);
      }
      yield* reject(candidate, "terminal projection baseline verification failure");
      return yield* Effect.failCause(verificationExit.cause);
    }

    const matches = verificationExit.value;
    if (!matches) {
      yield* reject(
        candidate,
        `normalized replay hash mismatch: expected ${candidate.payloadHash}`,
      );
      return false;
    }
    const markVerifiedExit = yield* Effect.exit(
      input.baselines.markVerified(
        candidate.baselineId,
        candidate.sequence,
        new Date().toISOString(),
        ...(sealed ? [PROJECTION_BASELINE_SEALED_DETAIL] : []),
      ),
    );
    if (Exit.isFailure(markVerifiedExit)) {
      if (!Cause.hasInterruptsOnly(markVerifiedExit.cause)) {
        yield* reject(candidate, "terminal projection baseline finalization failure");
      }
      return yield* Effect.failCause(markVerifiedExit.cause);
    }
    if (sealed) {
      yield* Effect.logInfo("projection baseline sealed from live projections", {
        sequence: candidate.sequence,
        previousReplayVersion,
        replayVersion: PROJECTION_REPLAY_VERSION,
      });
    }
    return true;
  });

  /**
   * One verification at a time across every caller. `createCandidate` hands concurrent callers
   * the same candidate row, which then shares one workspace file; one caller's rejection can
   * delete the row the other is about to mark verified, and a compacting caller can remove the
   * replay prefix the other is still reading. Each loser reported a failure that the baseline
   * coordinators then held for their whole cooldown, stalling canonical cleanup.
   */
  const verification = Semaphore.makeUnsafe(1);

  const verifyLatestCandidate = Effect.fn("verifyLatestProjectionBaselineCandidate")(function* () {
    const source = yield* input.baselines.latestVerified();
    yield* mismatchBackoff.assertReady(Option.getOrNull(source)?.baselineId ?? null);
    const candidateOption = yield* input.baselines.createCandidate(input.projectorNames);
    if (Option.isNone(candidateOption)) return;
    yield* verify(candidateOption.value);
  });

  const verifyThrough = Effect.fn("verifyProjectionBaselineThrough")(function* () {
    yield* verification.withPermits(1)(verifyLatestCandidate());
  });

  const compact = Effect.fn("compactCanonicalProjectionEvents")(function* (batchSize = 500) {
    yield* verification.withPermits(1)(
      Effect.gen(function* () {
        yield* verifyLatestCandidate();
        if (input.eventStore.compactVerifiedPrefix) {
          const result = yield* input.eventStore.compactVerifiedPrefix(batchSize);
          yield* increment(threadRetentionCompactionRows, {}, result.deletedCount);
        }
      }),
    );
  });

  return { compact, verify, verifyThrough };
}
