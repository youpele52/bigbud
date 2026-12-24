import { Effect, Layer } from "effect";

import {
  OrchestrationReactor,
  type OrchestrationReactorShape,
} from "../Services/OrchestrationReactor.ts";
import { CheckpointReactor } from "../Services/CheckpointReactor.ts";
import { ProviderCommandReactor } from "../Services/ProviderCommandReactor.ts";
import { ProviderRuntimeIngestionService } from "../Services/ProviderRuntimeIngestion.ts";
import { SchedulerReactor } from "../Services/SchedulerReactor.ts";
import { ThreadWatchReactor } from "../Services/ThreadWatchReactor.ts";
import { LearningReactor } from "../Services/LearningReactor.ts";
import { ProviderTurnSupervisor } from "../Services/ProviderTurnSupervisor.ts";
import { ThreadOrganizationReactor } from "../Services/ThreadOrganizationReactor.ts";
import { ChildAccessSyncReactor } from "../Services/ChildAccessSyncReactor.ts";
import { makeReadModelResidencySweeper } from "./ReadModelResidencySweeper.ts";

export const makeOrchestrationReactor = Effect.gen(function* () {
  const providerRuntimeIngestion = yield* ProviderRuntimeIngestionService;
  const providerCommandReactor = yield* ProviderCommandReactor;
  const checkpointReactor = yield* CheckpointReactor;
  const schedulerReactor = yield* SchedulerReactor;
  const threadWatchReactor = yield* ThreadWatchReactor;
  const learningReactor = yield* LearningReactor;
  const providerTurnSupervisor = yield* ProviderTurnSupervisor;
  const threadOrganizationReactor = yield* ThreadOrganizationReactor;
  const childAccessSyncReactor = yield* ChildAccessSyncReactor;
  const readModelResidency = yield* makeReadModelResidencySweeper();

  const start: OrchestrationReactorShape["start"] = Effect.fn("start")(function* () {
    yield* providerRuntimeIngestion.start();
    // The single turn health and sleep recovery loop.
    yield* providerTurnSupervisor.start();
    yield* providerCommandReactor.start();
    yield* checkpointReactor.start();
    yield* schedulerReactor.start();
    yield* threadWatchReactor.start();
    yield* learningReactor.start();
    yield* threadOrganizationReactor.start();
    // Children follow their parent's access (child-access-follows-parent plan).
    yield* childAccessSyncReactor.start();
    // Bounds the engine read model (F-B4): idle threads are evicted and rehydrate on access.
    yield* readModelResidency.start();
  });

  return {
    start,
  } satisfies OrchestrationReactorShape;
});

export const OrchestrationReactorLive = Layer.effect(
  OrchestrationReactor,
  makeOrchestrationReactor,
);
