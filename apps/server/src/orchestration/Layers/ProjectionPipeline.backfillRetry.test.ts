import { assert, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { runUsageBackfillWithRetry } from "./ProjectionPipeline.backfillRetry.ts";

it.effect("retries a failed backfill with growing pauses until it succeeds", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const fiber = yield* Effect.forkChild(
      runUsageBackfillWithRetry(
        Effect.suspend(() => (++attempts < 3 ? Effect.fail(new Error("busy")) : Effect.void)),
      ),
    );
    yield* TestClock.adjust("29 seconds");
    assert.equal(attempts, 1);
    yield* TestClock.adjust("1 second");
    assert.equal(attempts, 2);
    yield* TestClock.adjust("59 seconds");
    assert.equal(attempts, 2);
    yield* TestClock.adjust("1 second");
    assert.equal(attempts, 3);
    yield* Fiber.join(fiber);
  }),
);
