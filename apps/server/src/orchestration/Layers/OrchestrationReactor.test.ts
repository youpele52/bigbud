import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { CheckpointReactor } from "../Services/CheckpointReactor.ts";
import { ProviderCommandReactor } from "../Services/ProviderCommandReactor.ts";
import { ProviderRuntimeIngestionService } from "../Services/ProviderRuntimeIngestion.ts";
import { OrchestrationReactor } from "../Services/OrchestrationReactor.ts";
import { SchedulerReactor } from "../Services/SchedulerReactor.ts";
import { ThreadWatchReactor } from "../Services/ThreadWatchReactor.ts";
import { LearningReactor } from "../Services/LearningReactor.ts";
import { ThreadOrganizationReactor } from "../Services/ThreadOrganizationReactor.ts";
import { ChildAccessSyncReactor } from "../Services/ChildAccessSyncReactor.ts";
import { ProviderTurnSupervisor } from "../Services/ProviderTurnSupervisor.ts";
import { makeOrchestrationReactor } from "./OrchestrationReactor.ts";

describe("OrchestrationReactor", () => {
  let runtime: ManagedRuntime.ManagedRuntime<OrchestrationReactor, never> | null = null;

  afterEach(async () => {
    if (runtime) {
      await runtime.dispose();
    }
    runtime = null;
  });

  it("starts provider ingestion, the turn supervisor, provider command, and checkpoint reactors", async () => {
    const started: string[] = [];

    runtime = ManagedRuntime.make(
      Layer.effect(OrchestrationReactor, makeOrchestrationReactor).pipe(
        Layer.provideMerge(
          Layer.succeed(ProviderRuntimeIngestionService, {
            start: () => {
              started.push("provider-runtime-ingestion");
              return Effect.void;
            },
            drain: Effect.void,
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(ProviderCommandReactor, {
            start: () => {
              started.push("provider-command-reactor");
              return Effect.void;
            },
            drain: Effect.void,
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(CheckpointReactor, {
            start: () => {
              started.push("checkpoint-reactor");
              return Effect.void;
            },
            drain: Effect.void,
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(SchedulerReactor, {
            start: () => {
              started.push("scheduler-reactor");
              return Effect.void;
            },
            triggerNow: () => Effect.succeed({ status: "dispatched" as const }),
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(ThreadWatchReactor, {
            start: () => {
              started.push("thread-watch-reactor");
              return Effect.void;
            },
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(ThreadOrganizationReactor, {
            start: () => {
              started.push("thread-organization-reactor");
              return Effect.void;
            },
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(ChildAccessSyncReactor, {
            start: () => {
              started.push("child-access-sync-reactor");
              return Effect.void;
            },
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(LearningReactor, {
            start: () => {
              started.push("learning-reactor");
              return Effect.void;
            },
          }),
        ),
        Layer.provideMerge(
          Layer.succeed(ProviderTurnSupervisor, {
            start: () => {
              started.push("provider-turn-supervisor");
              return Effect.void;
            },
            runPass: Effect.void,
          }),
        ),
      ),
    );

    const reactor = await runtime.runPromise(Effect.service(OrchestrationReactor));
    const scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reactor.start().pipe(Scope.provide(scope)));

    expect(started).toEqual([
      "provider-runtime-ingestion",
      "provider-turn-supervisor",
      "provider-command-reactor",
      "checkpoint-reactor",
      "scheduler-reactor",
      "thread-watch-reactor",
      "learning-reactor",
      "thread-organization-reactor",
      "child-access-sync-reactor",
    ]);

    await Effect.runPromise(Scope.close(scope, Exit.void));
  });
});
