import { type OrchestrationEvent } from "@bigbud/contracts";
import { Cause, Effect, Layer, Option, Schedule, Stream } from "effect";
import { makeKeyedDrainableWorkers } from "../keyedDrainableWorkers.ts";

import {
  ProviderCommandReactor,
  type ProviderCommandReactorShape,
} from "../Services/ProviderCommandReactor.ts";
import { makeProviderCommandHandlers } from "./ProviderCommandReactorHandlers.ts";
import { makePromptSuggestionReactorStart } from "./PromptSuggestionReactor.live.ts";
import { DirectResourceCleanupRepository } from "../../persistence/Services/DirectResourceCleanupRepository.ts";
import { makeDirectResourceCleanupRepository } from "../../persistence/Layers/DirectResourceCleanupRepository.ts";
import { makeTextGenerationRequestRecovery } from "./ProviderCommandReactor.textGenerationRecovery.ts";
import { makeTitleStageRecovery } from "./ProviderCommandReactor.titleRecovery.ts";
import { makeTerminalThreadTitleStart } from "./TerminalThreadTitleReactor.ts";
import { failUnhandledTurnStart } from "./ProviderCommandReactor.turnStartBackstop.ts";
import { recoverUnhandledTurnStarts } from "./ProviderCommandReactor.turnStartRecovery.ts";
import { makeTurnStartWatchdogPass } from "./ProviderCommandReactor.turnStartWatchdog.ts";

type ProviderIntentEvent = Extract<
  OrchestrationEvent,
  {
    type:
      | "project.deletion-requested"
      | "thread.meta-updated"
      | "thread.runtime-mode-set"
      | "thread.provider-modes-set"
      | "thread.turn-start-requested"
      | "thread.message-sent"
      | "thread.activity-appended"
      | "thread.turn-interrupt-requested"
      | "thread.turn-steer-requested"
      | "thread.approval-response-requested"
      | "thread.user-input-response-requested"
      | "thread.session-stop-requested"
      | "thread.deletion-requested";
  }
>;

import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";

import { WorkspaceRecovery } from "../../workspace-access/WorkspaceRecovery.ts";
import { WorkspaceTaskAccess } from "../../workspace-access/WorkspaceTaskAccess.ts";

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const workspaceRecovery = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceRecovery));
  const workspaceAccess = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceTaskAccess));
  const reconcileWorkspaceAccess =
    workspaceAccess
      ?.reconcileDeleted()
      .pipe(
        Effect.catch(() =>
          Effect.logWarning(
            "Could not reconcile deleted workspace tasks; retrying on the next maintenance pass.",
          ),
        ),
      ) ?? Effect.void;
  const handlers = yield* makeProviderCommandHandlers;
  const startPromptSuggestions = yield* makePromptSuggestionReactorStart;
  const recoverTextGenerationRequests = yield* makeTextGenerationRequestRecovery;
  const recoverTitleStages = yield* makeTitleStageRecovery;
  const startTerminalTitles = yield* makeTerminalThreadTitleStart;
  const cleanupRepositoryService = yield* Effect.serviceOption(DirectResourceCleanupRepository);
  const cleanupRepository = Option.isSome(cleanupRepositoryService)
    ? cleanupRepositoryService.value
    : yield* makeDirectResourceCleanupRepository;

  const processDomainEventSafely = (event: ProviderIntentEvent) =>
    handlers.processDomainEvent(event).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        const logged = Effect.logWarning("provider command reactor failed to process event", {
          eventType: event.type,
          cause: Cause.pretty(cause),
        });
        if (event.type !== "thread.turn-start-requested") return logged;
        return logged.pipe(
          Effect.andThen(failUnhandledTurnStart({ orchestrationEngine, event, cause })),
          Effect.catchCause((failureCause) =>
            Cause.hasInterruptsOnly(failureCause)
              ? Effect.failCause(failureCause)
              : Effect.logWarning("could not record an unhandled turn start failure", {
                  threadId: event.payload.threadId,
                  cause: Cause.pretty(failureCause),
                }),
          ),
        );
      }),
    );

  // Per-aggregate workers: each thread or project gets its own DrainableWorker so that a slow
  // operation on one (e.g. spawning the Codex process) does not block intent events for any
  // other. Idle workers are closed and recreated on demand (F-B2, `keyedDrainableWorkers`).
  const aggregateWorkers = yield* makeKeyedDrainableWorkers(processDomainEventSafely);

  const start: ProviderCommandReactorShape["start"] = Effect.fn("start")(function* () {
    yield* startTerminalTitles();
    const processEvent = Effect.fn("processEvent")(function* (event: OrchestrationEvent) {
      if (event.type === "thread.deleted" || event.type === "project.deleted")
        yield* reconcileWorkspaceAccess;
      if (
        event.type === "project.deletion-requested" ||
        event.type === "thread.meta-updated" ||
        event.type === "thread.runtime-mode-set" ||
        event.type === "thread.provider-modes-set" ||
        event.type === "thread.turn-start-requested" ||
        event.type === "thread.message-sent" ||
        (event.type === "thread.activity-appended" &&
          (event.payload.activity.kind === "text-generation.model-succeeded" ||
            event.payload.activity.kind === "text-generation.user-turn-bound" ||
            event.payload.activity.kind === "text-generation.retry-requested")) ||
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.turn-steer-requested" ||
        event.type === "thread.approval-response-requested" ||
        event.type === "thread.user-input-response-requested" ||
        event.type === "thread.session-stop-requested" ||
        event.type === "thread.deletion-requested"
      ) {
        return yield* aggregateWorkers.enqueue(
          "projectId" in event.payload
            ? `project:${event.payload.projectId}`
            : `thread:${event.payload.threadId}`,
          event,
        );
      }
    });

    // Subscribe before either durable scan. The scans are the startup fence: any
    // intent committed before subscription is found below, while later intents
    // are delivered to the live worker stream.
    yield* Effect.forkScoped(
      Stream.runForEach(orchestrationEngine.streamDomainEvents, processEvent),
    );
    if (workspaceRecovery) yield* workspaceRecovery.start;
    // Generated prompt suggestions (Phase 7) run beside, never inside, the intent workers.
    yield* startPromptSuggestions();
    yield* handlers.startMetadataGeneration();
    yield* Effect.yieldNow;
    yield* recoverTextGenerationRequests(handlers.processTextGenerationActivity);
    yield* recoverTitleStages(handlers.processTextGenerationActivity).pipe(
      Effect.catch((cause) => Effect.logWarning("could not recover staged title jobs", { cause })),
    );
    yield* recoverUnhandledTurnStarts({
      orchestrationEngine,
      process: (event) => processEvent(event).pipe(Effect.asVoid),
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("could not recover unhandled turn starts", { cause }),
      ),
    );
    const turnStartWatchdogPass = makeTurnStartWatchdogPass(orchestrationEngine);
    yield* Effect.forkScoped(
      reconcileWorkspaceAccess.pipe(
        Effect.andThen(turnStartWatchdogPass()),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("turn start watchdog pass failed", { cause: Cause.pretty(cause) }),
        ),
        Effect.repeat(Schedule.spaced("30 seconds")),
      ),
    );

    let cursorAt = "";
    let cursorId = "";
    while (true) {
      const intents = yield* cleanupRepository
        .listRecoverableIntents({
          requestedAfter: cursorAt,
          intentAfter: cursorId,
          limit: 100,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("provider command reactor could not inspect cleanup intents", {
              detail: String(error),
            }).pipe(Effect.as([])),
          ),
        );
      yield* Effect.forEach(
        intents,
        (intent) =>
          orchestrationEngine.readEventsByCommandId!(intent.commandId as never).pipe(
            Effect.flatMap((events) => {
              const event = events.find((candidate) => candidate.eventId === intent.eventId);
              return event &&
                (event.type === "thread.deletion-requested" ||
                  event.type === "project.deletion-requested")
                ? processEvent(event)
                : Effect.void;
            }),
            Effect.catch((error) =>
              Effect.logWarning("provider command reactor could not recover cleanup intent", {
                eventId: intent.eventId,
                detail: String(error),
              }),
            ),
          ),
        { concurrency: 1, discard: true },
      );
      const last = intents.at(-1);
      if (!last || intents.length < 100) break;
      cursorAt = last.requestedAt;
      cursorId = last.intentId;
    }
  });

  return {
    start,
    // Waits for every live per-aggregate worker, including ones created meanwhile.
    drain: aggregateWorkers.drain,
  } satisfies ProviderCommandReactorShape;
});

export const ProviderCommandReactorLive = Layer.effect(ProviderCommandReactor, make);
