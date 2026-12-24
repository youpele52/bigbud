import { TextGenerationError } from "@bigbud/contracts/workspace/git.errors.ts";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { PersistenceSqlError } from "../../persistence/Errors.ts";
import { ThreadMetadataGenerationRepository } from "../../persistence/Services/ThreadMetadataGeneration.ts";
import { makeMetadataCoordinator } from "./ThreadMetadataGeneration.coordinator.ts";
import {
  coordinatorTestLayer,
  makeCoordinatorFixture,
} from "./ThreadMetadataGeneration.coordinator.test-helpers.ts";

/** Runs one step while moving the clock through the waits between admission checks. */
const settleStep = <A, E>(step: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const worker = yield* Effect.forkChild(step);
    for (let tick = 0; tick < 200 && worker.pollUnsafe() === undefined; tick += 1)
      yield* TestClock.adjust("250 millis");
    return yield* Fiber.join(worker);
  });

const refusal = () =>
  new TextGenerationError({
    operation: "generateThreadTitle",
    detail: "Admission timed out",
    metadataOutcome: "unavailable",
  });

it.layer(coordinatorTestLayer)("metadata admission retries", (it) => {
  for (const { refusals, calls, state } of [
    { refusals: 2, calls: ["configured"], state: "completed" },
    { refusals: 3, calls: ["verified-thread"], state: "completed" },
    { refusals: 5, calls: ["verified-thread"], state: "completed" },
    { refusals: 6, calls: [], state: "exhausted" },
  ] as const) {
    it.effect(`${refusals} refused checks end ${state} after calling [${calls.join()}]`, () =>
      Effect.gen(function* () {
        const repository = yield* ThreadMetadataGenerationRepository;
        const f = makeCoordinatorFixture(repository);
        f.control.outcome = "success";
        const job = yield* f.create();
        const checkedAt: number[] = [];
        const coordinator = makeMetadataCoordinator({
          repository,
          textGeneration: f.textGeneration,
          host: {
            ...f.host,
            withDispatchAdmission: (_context, _path, claim) =>
              Effect.gen(function* () {
                checkedAt.push(yield* Clock.currentTimeMillis);
                if (checkedAt.length <= refusals) return yield* refusal();
                yield* claim;
              }),
          },
        });
        for (let index = 0; index < 3; index += 1) yield* settleStep(coordinator.step(job.jobId));
        assert.deepStrictEqual(f.control.calls, [...calls]);
        assert.strictEqual(checkedAt.length, Math.min(refusals + 1, 6));
        assert.isAtLeast(checkedAt[1]! - checkedAt[0]!, 2_000);
        assert.isAtLeast(checkedAt[2]! - checkedAt[1]!, 5_000);
        assert.strictEqual(Option.getOrThrow(yield* repository.get(job.jobId)).state, state);
        assert.strictEqual(
          (yield* repository.listPendingWarnings(100)).filter((w) => w.threadId === job.threadId)
            .length,
          state === "exhausted" ? 1 : 0,
        );
      }),
    );
  }

  it.effect("does not repeat a check whose refusal is permanent", () =>
    Effect.gen(function* () {
      const repository = yield* ThreadMetadataGenerationRepository;
      const f = makeCoordinatorFixture(repository);
      const job = yield* f.create();
      let checks = 0;
      const coordinator = makeMetadataCoordinator({
        repository,
        textGeneration: f.textGeneration,
        host: {
          ...f.host,
          withDispatchAdmission: () =>
            Effect.gen(function* () {
              checks += 1;
              return yield* new TextGenerationError({
                operation: "generateThreadTitle",
                detail: "Not allowed",
                kind: "invalid-input",
                metadataOutcome: "unavailable",
              });
            }),
        },
      });
      yield* coordinator.step(job.jobId);
      assert.strictEqual(checks, 1);
      assert.strictEqual((yield* repository.listAttempts(job.jobId))[0]?.state, "unavailable");
    }),
  );

  it.effect("repeats an unconfirmed provider identity check", () =>
    Effect.gen(function* () {
      const repository = yield* ThreadMetadataGenerationRepository;
      const f = makeCoordinatorFixture(repository);
      f.control.outcome = "success";
      const job = yield* f.create();
      let checks = 0;
      const coordinator = makeMetadataCoordinator({
        repository,
        textGeneration: f.textGeneration,
        host: {
          ...f.host,
          providerSettings: (context, path) => {
            checks += 1;
            return checks < 3 ? Effect.succeed(null) : f.host.providerSettings(context, path);
          },
        },
      });
      yield* settleStep(coordinator.step(job.jobId));
      assert.strictEqual(checks, 3);
      assert.deepStrictEqual(f.control.calls, ["configured"]);
    }),
  );

  for (const cause of ["failed-start", "slow-start"] as const) {
    it.effect(`never repeats a provider ${cause}, so the thread model gets its turn`, () =>
      Effect.gen(function* () {
        const repository = yield* ThreadMetadataGenerationRepository;
        const f = makeCoordinatorFixture(repository);
        f.control.outcome = "success";
        const job = yield* f.create();
        let starts = 0;
        const coordinator = makeMetadataCoordinator({
          repository,
          host: {
            ...f.host,
            withDispatchAdmission: (_context, path, claim) =>
              path.selection.model === "configured" ? Effect.fail(refusal()) : claim,
          },
          textGeneration: {
            ...f.textGeneration,
            generateThreadTitle: (input) =>
              Effect.gen(function* () {
                if (input.metadataAttempt?.selection.model === "configured") {
                  starts += 1;
                  if (cause === "failed-start") return yield* refusal();
                  yield* Effect.sleep("29 seconds");
                }
                return yield* f.textGeneration.generateThreadTitle(input);
              }),
          },
        });
        yield* settleStep(coordinator.step(job.jobId));
        assert.strictEqual(starts, 1);
        yield* settleStep(coordinator.step(job.jobId));
        assert.deepStrictEqual(f.control.calls, ["verified-thread"]);
      }),
    );
  }

  it.effect("does not repeat a refused durable claim", () =>
    Effect.gen(function* () {
      const repository = yield* ThreadMetadataGenerationRepository;
      let claims = 0;
      const f = makeCoordinatorFixture(repository);
      const job = yield* f.create();
      const coordinator = makeMetadataCoordinator({
        repository: {
          ...repository,
          claimDispatch: () =>
            Effect.sync(() => {
              claims += 1;
              return false;
            }),
        },
        textGeneration: f.textGeneration,
        host: f.host,
      });
      yield* settleStep(coordinator.step(job.jobId));
      assert.strictEqual(claims, 1);
      assert.deepStrictEqual(f.control.calls, []);
    }),
  );

  it.effect("stops retrying when the attempt is retired during the wait", () =>
    Effect.gen(function* () {
      const repository = yield* ThreadMetadataGenerationRepository;
      const f = makeCoordinatorFixture(repository);
      const job = yield* f.create();
      let checks = 0;
      const coordinator = makeMetadataCoordinator({
        repository,
        textGeneration: f.textGeneration,
        host: {
          ...f.host,
          withDispatchAdmission: () =>
            Effect.gen(function* () {
              checks += 1;
              return yield* refusal();
            }),
        },
      });
      const worker = yield* Effect.forkChild(coordinator.step(job.jobId));
      yield* TestClock.adjust("1 second");
      assert.strictEqual(checks, 1);
      const [attempt] = yield* repository.listAttempts(job.jobId);
      assert.isTrue(
        yield* repository.settleAttempt({ attempt: attempt!, state: "stale", at: f.control.at }),
      );
      yield* settleStep(Fiber.join(worker));
      assert.strictEqual(checks, 1);
      assert.strictEqual((yield* repository.listAttempts(job.jobId))[0]?.state, "stale");
    }),
  );
});

it.layer(coordinatorTestLayer)("metadata auxiliary preflight settlement", (it) => {
  for (const mode of ["refused", "missing-claim", "competing-winner", "lost-response"] as const) {
    it.effect(`settles only definitive prepared refusals: ${mode}`, () =>
      Effect.gen(function* () {
        const repository = yield* ThreadMetadataGenerationRepository;
        const f = makeCoordinatorFixture(repository);
        f.control.outcome = "success";
        const job = yield* f.create();
        const coordinator = makeMetadataCoordinator({
          repository,
          textGeneration: f.textGeneration,
          host: {
            ...f.host,
            withDispatchAdmission: (_context, _path, claim) =>
              Effect.gen(function* () {
                if (mode === "missing-claim") return;
                if (mode === "competing-winner") {
                  const [prepared] = yield* repository.listAttempts(job.jobId);
                  assert.isTrue(yield* repository.claimDispatch(prepared!, f.control.at));
                }
                if (mode === "lost-response") {
                  yield* claim;
                  return yield* new PersistenceSqlError({
                    operation: "admission.commit",
                    detail: "Lost response",
                  });
                }
                return yield* new TextGenerationError({
                  operation: "generateThreadTitle",
                  detail: "Admission refused",
                  metadataOutcome: "unavailable",
                });
              }),
          },
        });
        yield* settleStep(coordinator.step(job.jobId));
        const [attempt] = yield* repository.listAttempts(job.jobId);
        assert.strictEqual(
          attempt?.state,
          mode === "competing-winner"
            ? "dispatch-intent"
            : mode === "lost-response"
              ? "uncertain"
              : "unavailable",
        );
        assert.strictEqual(f.control.calls.length, 0);
        assert.strictEqual((yield* repository.listPendingWarnings(100)).length, 0);
        if (mode === "competing-winner" || mode === "lost-response") {
          f.advance(86_400_000);
          yield* coordinator.step(job.jobId);
          assert.strictEqual(f.control.calls.length, 0);
          assert.strictEqual((yield* repository.listAttempts(job.jobId)).length, 1);
        }
      }),
    );
  }
});
