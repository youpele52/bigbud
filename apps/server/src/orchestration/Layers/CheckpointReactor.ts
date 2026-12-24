import { type OrchestrationEvent, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { sameWorkspacePath } from "../../checkpointing/sameWorkspacePath.ts";
import { Cause, Effect, Layer, Stream } from "effect";
import { makeDrainableWorker } from "@bigbud/shared/DrainableWorker";

import { CheckpointStore } from "../../checkpointing/Services/CheckpointStore.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { CheckpointReactor, type CheckpointReactorShape } from "../Services/CheckpointReactor.ts";
import {
  ensureOrchestrationThreadState,
  OrchestrationEngineService,
  getOrchestrationThread,
} from "../Services/OrchestrationEngine.ts";
import { RuntimeReceiptBus } from "../Services/RuntimeReceiptBus.ts";
import { CheckpointStoreError } from "../../checkpointing/Errors.ts";
import { OrchestrationDispatchError } from "../Errors.ts";
import { WorkspaceEntries } from "../../workspace/Services/WorkspaceEntries.ts";
import { GitStatusBroadcaster } from "../../git/Services/GitStatusBroadcaster.ts";
import {
  makeAppendRevertFailureActivity,
  makeAppendCaptureFailureActivity,
  makeCaptureAndDispatchCheckpoint,
  makeResolveCheckpointCwd,
  makeResolveSessionRuntimeForThread,
  toTurnId,
} from "./CheckpointReactorCapture.ts";
import {
  makeCaptureCheckpointFromPlaceholder,
  makeCaptureCheckpointFromTurnCompletion,
} from "./CheckpointReactorCapture.handlers.ts";
import { makeHandleRevertRequested } from "./CheckpointReactorRevert.ts";
import {
  checkpointRefForThreadTurn,
  resolveThreadWorkspaceCwd,
  workspaceCheckpointBaselineRef,
} from "../../checkpointing/Utils.ts";
import { makeHandlePathCheckpointRequested } from "./CheckpointReactorPath.ts";
import { isInspectedTerminal } from "../../provider/Services/ProviderInspectionTerminal.ts";
import type { ProviderServiceError } from "../../provider/Errors.ts";

type ReactorInput =
  | { readonly source: "runtime"; readonly event: ProviderRuntimeEvent }
  | { readonly source: "domain"; readonly event: OrchestrationEvent };

const make = Effect.gen(function* () {
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const checkpointStore = yield* CheckpointStore;
  const receiptBus = yield* RuntimeReceiptBus;
  const workspaceEntries = yield* WorkspaceEntries;
  const gitStatusBroadcaster = yield* GitStatusBroadcaster;

  // Build curried helpers
  const appendRevertFailureActivity = makeAppendRevertFailureActivity(orchestrationEngine);
  const appendCaptureFailureActivity = makeAppendCaptureFailureActivity(orchestrationEngine);
  const resolveSessionRuntimeForThread = makeResolveSessionRuntimeForThread(
    orchestrationEngine,
    providerService,
  );
  const resolveCheckpointCwd = makeResolveCheckpointCwd(resolveSessionRuntimeForThread);
  const captureAndDispatchCheckpoint = makeCaptureAndDispatchCheckpoint(
    orchestrationEngine,
    checkpointStore,
    receiptBus,
    workspaceEntries,
    appendCaptureFailureActivity,
  );
  const captureCheckpointFromTurnCompletion = makeCaptureCheckpointFromTurnCompletion(
    orchestrationEngine,
    resolveCheckpointCwd,
    captureAndDispatchCheckpoint,
  );
  const captureCheckpointFromPlaceholder = makeCaptureCheckpointFromPlaceholder(
    orchestrationEngine,
    resolveCheckpointCwd,
    captureAndDispatchCheckpoint,
  );
  const handleRevertRequested = makeHandleRevertRequested(
    orchestrationEngine,
    providerService,
    checkpointStore,
    workspaceEntries,
    appendRevertFailureActivity,
    resolveSessionRuntimeForThread,
  );
  const handlePathCheckpointRequested = makeHandlePathCheckpointRequested(
    orchestrationEngine,
    checkpointStore,
    workspaceEntries,
  );

  const ensurePreTurnBaselineFromTurnStart = Effect.fn("ensurePreTurnBaselineFromTurnStart")(
    function* (event: Extract<ProviderRuntimeEvent, { type: "turn.started" }>) {
      const turnId = toTurnId(event.turnId);
      if (!turnId) return;

      // Checkpoint counts need the full history; hydrated if the thread is not resident.
      const thread = yield* getOrchestrationThread(orchestrationEngine, event.threadId, "history");
      if (!thread) return;
      // A resident thread's project is resident too (installed with it, never evicted).
      const readModel = yield* orchestrationEngine.getReadModel();

      const checkpointCwd = yield* resolveCheckpointCwd({
        threadId: thread.id,
        thread,
        projects: readModel.projects,
        preferSessionRuntime: true,
      });
      if (!checkpointCwd) return;

      const defaultCwd = resolveThreadWorkspaceCwd({ thread, projects: readModel.projects });
      const workspaceScoped = !(yield* sameWorkspacePath(checkpointCwd, defaultCwd));
      const currentTurnCount = thread.checkpoints.reduce(
        (maxTurnCount: number, checkpoint: any) =>
          Math.max(maxTurnCount, checkpoint.checkpointTurnCount),
        0,
      );
      const baselineCheckpointRef = workspaceScoped
        ? workspaceCheckpointBaselineRef(thread.id, checkpointCwd)
        : checkpointRefForThreadTurn(thread.id, currentTurnCount);
      const baselineExists = yield* checkpointStore.hasCheckpointRef({
        cwd: checkpointCwd,
        checkpointRef: baselineCheckpointRef,
      });
      if (baselineExists) return;

      yield* checkpointStore.captureCheckpoint({
        cwd: checkpointCwd,
        checkpointRef: baselineCheckpointRef,
      });
      yield* receiptBus.publish({
        type: "checkpoint.baseline.captured",
        threadId: thread.id,
        checkpointTurnCount: currentTurnCount,
        checkpointRef: baselineCheckpointRef,
        createdAt: event.createdAt,
      });
    },
  );

  const ensurePreTurnBaselineFromDomainTurnStart = Effect.fn(
    "ensurePreTurnBaselineFromDomainTurnStart",
  )(function* (
    event: Extract<
      OrchestrationEvent,
      { type: "thread.turn-start-requested" | "thread.message-sent" }
    >,
  ) {
    if (event.type === "thread.message-sent") {
      if (
        event.payload.role !== "user" ||
        event.payload.streaming ||
        event.payload.turnId !== null
      ) {
        return;
      }
    }

    if (event.type === "thread.turn-start-requested" && event.payload.nextTurnWorkspace) return;

    const threadId = event.payload.threadId;
    const thread = yield* getOrchestrationThread(orchestrationEngine, threadId, "history");
    if (!thread) return;
    const readModel = yield* orchestrationEngine.getReadModel();

    const checkpointCwd = yield* resolveCheckpointCwd({
      threadId,
      thread,
      projects: readModel.projects,
      preferSessionRuntime: false,
    });
    if (!checkpointCwd) return;

    const currentTurnCount = thread.checkpoints.reduce(
      (maxTurnCount: number, checkpoint: any) =>
        Math.max(maxTurnCount, checkpoint.checkpointTurnCount),
      0,
    );
    const baselineCheckpointRef = checkpointRefForThreadTurn(threadId, currentTurnCount);
    const baselineExists = yield* checkpointStore.hasCheckpointRef({
      cwd: checkpointCwd,
      checkpointRef: baselineCheckpointRef,
    });
    if (baselineExists) return;

    yield* checkpointStore.captureCheckpoint({
      cwd: checkpointCwd,
      checkpointRef: baselineCheckpointRef,
    });
    yield* receiptBus.publish({
      type: "checkpoint.baseline.captured",
      threadId,
      checkpointTurnCount: currentTurnCount,
      checkpointRef: baselineCheckpointRef,
      createdAt: event.occurredAt,
    });
  });

  const refreshLocalGitStatusFromTurnCompletion = Effect.fn(
    "refreshLocalGitStatusFromTurnCompletion",
  )(function* (event: Extract<ProviderRuntimeEvent, { type: "turn.completed" }>) {
    const sessionRuntime = yield* resolveSessionRuntimeForThread(event.threadId);
    if (sessionRuntime._tag !== "Some") {
      return;
    }

    yield* gitStatusBroadcaster.refreshLocalStatus(sessionRuntime.value.cwd).pipe(
      Effect.catch((error: any) =>
        Effect.logWarning("failed to refresh local git status after turn completion", {
          threadId: event.threadId,
          turnId: event.turnId ?? null,
          cwd: sessionRuntime.value.cwd,
          detail: error.message,
        }),
      ),
    );
  });

  const processDomainEvent = Effect.fn("processDomainEvent")(function* (event: OrchestrationEvent) {
    if ("threadId" in event.payload) {
      yield* ensureOrchestrationThreadState(orchestrationEngine, event.payload.threadId, "history");
    }
    if (event.type === "thread.turn-start-requested" || event.type === "thread.message-sent") {
      yield* ensurePreTurnBaselineFromDomainTurnStart(event);
      return;
    }

    if (event.type === "thread.checkpoint-revert-requested") {
      yield* handleRevertRequested(event).pipe(
        Effect.catch((error: any) =>
          appendRevertFailureActivity({
            threadId: event.payload.threadId,
            turnCount: event.payload.turnCount,
            detail: error.message,
            createdAt: new Date().toISOString(),
          }),
        ),
      );
      return;
    }

    if (
      event.type === "thread.path-checkpoint-capture-requested" ||
      event.type === "thread.path-checkpoint-restore-requested"
    ) {
      yield* handlePathCheckpointRequested(event);
      return;
    }

    if (event.type === "thread.turn-diff-completed") {
      yield* captureCheckpointFromPlaceholder(event).pipe(
        Effect.catch((error: any) =>
          appendCaptureFailureActivity({
            threadId: event.payload.threadId,
            turnId: event.payload.turnId,
            detail: error.message,
            createdAt: new Date().toISOString(),
          }).pipe(Effect.catch(() => Effect.void)),
        ),
      );
    }
  });

  const processRuntimeEvent = Effect.fn("processRuntimeEvent")(function* (
    event: ProviderRuntimeEvent,
  ) {
    yield* ensureOrchestrationThreadState(orchestrationEngine, event.threadId, "history");
    if (event.type === "turn.started") {
      yield* ensurePreTurnBaselineFromTurnStart(event);
      return;
    }

    if (event.type === "turn.completed") {
      const turnId = toTurnId(event.turnId);
      yield* refreshLocalGitStatusFromTurnCompletion(event);
      yield* captureCheckpointFromTurnCompletion(event).pipe(
        Effect.catch((error) =>
          appendCaptureFailureActivity({
            threadId: event.threadId,
            turnId,
            detail: error.message,
            createdAt: new Date().toISOString(),
          }).pipe(
            Effect.catch(() => Effect.void),
            Effect.andThen(isInspectedTerminal(event) ? Effect.fail(error) : Effect.void),
          ),
        ),
      );
      yield* providerService.acknowledgeInspectionTerminal?.(event, "checkpoint") ?? Effect.void;
      return;
    }
  });

  const processInput = (
    input: ReactorInput,
  ): Effect.Effect<
    void,
    CheckpointStoreError | OrchestrationDispatchError | ProviderServiceError,
    never
  > =>
    input.source === "domain" ? processDomainEvent(input.event) : processRuntimeEvent(input.event);

  const processInputSafely = (input: ReactorInput) =>
    processInput(input).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.failCause(cause);
        }
        return Effect.logWarning("checkpoint reactor failed to process input", {
          source: input.source,
          eventType: input.event.type,
          cause: Cause.pretty(cause),
        });
      }),
    );

  const worker = yield* makeDrainableWorker(processInputSafely);

  const start: CheckpointReactorShape["start"] = Effect.fn("start")(function* () {
    yield* Effect.forkScoped(
      Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
        if (
          event.type !== "thread.turn-start-requested" &&
          event.type !== "thread.message-sent" &&
          event.type !== "thread.checkpoint-revert-requested" &&
          event.type !== "thread.path-checkpoint-capture-requested" &&
          event.type !== "thread.path-checkpoint-restore-requested" &&
          event.type !== "thread.turn-diff-completed"
        ) {
          return Effect.void;
        }
        return worker.enqueue({ source: "domain", event });
      }),
    );

    yield* Effect.forkScoped(
      Stream.runForEach(providerService.streamEvents, (event) => {
        if (event.type !== "turn.started" && event.type !== "turn.completed") {
          return Effect.void;
        }
        return worker.enqueue({ source: "runtime", event });
      }),
    );
  });

  return {
    start,
    drain: worker.drain,
  } satisfies CheckpointReactorShape;
});

export const CheckpointReactorLive = Layer.effect(CheckpointReactor, make);
