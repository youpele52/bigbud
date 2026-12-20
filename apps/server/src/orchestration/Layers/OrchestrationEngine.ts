import type { OrchestrationReadModel, ThreadId } from "@bigbud/contracts";
import * as SqlClient from "effect/sql/SqlClient";
import { makeWorktreeReservations } from "../../git/Layers/WorktreeReservations.ts";
import { assertWorkspaceCommandAdmission } from "../ProjectWorkspace.engineTransition.ts";
import { reconcileProjectWorkspaceStartup } from "../ProjectWorkspace.nativeStartup.ts";
import {
  Cause,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Semaphore,
} from "effect";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import { OrchestrationCommandInvariantError, type OrchestrationDispatchError } from "../Errors.ts";
import { createEmptyReadModel } from "../projectorReadModel.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { ProjectionOperationalStateQuery } from "../Services/ProjectionOperationalStateQuery.ts";
import { ProjectionCatalogQuery } from "../Services/ProjectionCatalogQuery.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import { ProjectionNoteRepository } from "../../persistence/Services/ProjectionNotes.ts";
import { ProjectionKanbanRepository } from "../../persistence/Services/ProjectionKanban.ts";
import { rehydrateThreadTitleLocks } from "../../orchestration-tools/ThreadTitleLock.ts";
import { ComputerUse } from "../../computer-use/Services/ComputerUse.ts";
import { ComputerUseActivity } from "../../computer-use/Services/ComputerUseActivity.ts";
import { BrowserManager } from "../../browser/Services/BrowserManager.ts";
import { BrowserManagerLive } from "../../browser/Layers/BrowserManager.ts";
import { VisibleBrowserControl } from "../../browser/Services/VisibleBrowserControl.ts";
import { ServerConfig } from "../../startup/config.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { ThreadDelegationRepository } from "../../persistence/Services/ThreadDelegations.ts";
import { ThreadDelegationRepositoryLive } from "../../persistence/Layers/ThreadDelegations.ts";
import { ProjectionThreadWatchRepository } from "../../persistence/Services/ProjectionThreadWatches.ts";
import { ProjectionThreadWatchRepositoryLive } from "../../persistence/Layers/ProjectionThreadWatches.ts";
import { ThreadRetentionRepositoryLive } from "../../persistence/Layers/ThreadRetentionRepository.ts";
import { ThreadDeletion, ThreadDeletionLive } from "../../deletion/Services/ThreadDeletion.ts";
import { VisibleBrowserControlLive } from "../../browser/Layers/VisibleBrowserControl.ts";
import { makeThreadStateHydrator } from "./OrchestrationEngine.hydration.ts";
import { makeThreadResidency, ReadModelResidencyConfig } from "./OrchestrationEngine.residency.ts";
import { makeReadModelResidencyApi } from "./OrchestrationEngine.residencyApi.ts";
import { enqueueQueuedPromptRecovery } from "./OrchestrationEngine.lifecycleFlush.ts";
import { RuntimeMaintenanceGate } from "../../command-admission/RuntimeMaintenanceGate.ts";
import { makeOrphanedPendingTurnStartCommand } from "../PendingTurnStart.logic.ts";
import {
  type CommandEnvelope,
  makeCommandProcessor,
} from "./OrchestrationEngine.commandProcessing.ts";
import { settlePreflightFailure } from "./OrchestrationEngine.preflight.ts";
import { makeDeletionFence } from "./OrchestrationEngine.deletionFence.ts";
import { makeThreadOwnershipResolver } from "./OrchestrationEngine.ownership.ts";
import { readRecoveredQueueDraft } from "./OrchestrationEngine.recoveredQueue.ts";
import { makePrepareCommandState } from "./OrchestrationEngine.prepareCommandState.ts";
import { makeCommandOutcomeQuery } from "./OrchestrationEngine.commandOutcome.ts";
import { makeOrchestrationDomainEventDistribution } from "./OrchestrationEngine.domainEvents.ts";
import { WorkspaceIsolationSelectionLive } from "../../workspace-access/WorkspaceIsolationSelection.ts";
import { installOrchestrationEngineToolDispatchers } from "./OrchestrationEngine.toolDispatcher.ts";
import { guardMaintenanceThreadCommand } from "../MaintenanceThreadGuard.ts";
import { calculateCommandPayloadDigest } from "../commandDigest.ts";
import { validateBootstrapSubmissionIdentity } from "./OrchestrationEngine.bootstrapIdentity.ts";
import { OrchestrationBootstrapRecipeRepository } from "../../persistence/Services/OrchestrationBootstrapRecipes.ts";
import {
  ORCHESTRATION_COMMAND_DEADLINE_MS,
  ORCHESTRATION_COMMAND_QUEUE_CAPACITY,
  ORCHESTRATION_COMMAND_QUEUE_RESERVED_CAPACITY,
  makeBoundedCommandAdmission,
  withCommandAdmissionDeadline,
} from "../../command-admission/CommandAdmission.ts";
const makeOrchestrationEngine = Effect.gen(function* () {
  const eventStore = yield* OrchestrationEventStore;
  const commandReceiptRepository = yield* OrchestrationCommandReceiptRepository;
  const bootstrapRecipes = yield* Effect.serviceOption(OrchestrationBootstrapRecipeRepository);
  const projectionPipeline = yield* OrchestrationProjectionPipeline;
  const operationalQueryOption = yield* Effect.serviceOption(ProjectionOperationalStateQuery);
  const projectionCatalogQuery = yield* Effect.serviceOption(ProjectionCatalogQuery);
  const computerUse = yield* ComputerUse;
  const computerUseActivity = yield* Effect.serviceOption(ComputerUseActivity);
  const browser = yield* BrowserManager;
  const visibleBrowser = yield* VisibleBrowserControl;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig;
  const serverSettingsService = yield* ServerSettingsService;
  const threadDelegationRepository = yield* ThreadDelegationRepository;
  const threadWatchRepository = yield* ProjectionThreadWatchRepository;
  const notes = yield* Effect.serviceOption(ProjectionNoteRepository);
  const kanban = yield* Effect.serviceOption(ProjectionKanbanRepository);
  const threadDeletion = yield* ThreadDeletion;
  // Reservations are persisted SQL state, available before hydration or startup flush recovery.
  const workspaceSql = yield* SqlClient.SqlClient;
  yield* reconcileProjectWorkspaceStartup(workspaceSql);
  const worktreeReservations = makeWorktreeReservations(workspaceSql);

  let readModel = createEmptyReadModel(new Date().toISOString());
  const commandSemaphore = yield* Semaphore.make(1);
  const serverEpoch = crypto.randomUUID();
  const residencyConfig = yield* ReadModelResidencyConfig;
  const residency = makeThreadResidency(residencyConfig.bounds, residencyConfig.nowMs);
  const threadStateHydrator = Option.isSome(operationalQueryOption)
    ? makeThreadStateHydrator({
        query: operationalQueryOption.value,
        eventStore,
        readModel: () => readModel,
        residency,
        install: ({ threadId, thread, project }) => {
          const threads = thread
            ? [...readModel.threads.filter((candidate) => candidate.id !== threadId), thread]
            : readModel.threads.filter((candidate) => candidate.id !== threadId);
          const projects = project
            ? [...readModel.projects.filter((candidate) => candidate.id !== project.id), project]
            : readModel.projects;
          readModel = { ...readModel, projects, threads };
        },
        evict: (threadIds) => {
          readModel = {
            ...readModel,
            threads: readModel.threads.filter((thread) => !threadIds.has(thread.id)),
          };
        },
      })
    : null;
  const commandAdmission = yield* makeBoundedCommandAdmission<CommandEnvelope>({
    capacity: ORCHESTRATION_COMMAND_QUEUE_CAPACITY,
    queue: "orchestration",
    reservedCapacity: ORCHESTRATION_COMMAND_QUEUE_RESERVED_CAPACITY,
  });
  const domainEvents = yield* makeOrchestrationDomainEventDistribution({
    initialSequence: () => readModel.snapshotSequence,
    readReplay: eventStore.readReplay,
  });
  const processEnvelope = yield* makeCommandProcessor({
    commandAdmission,
    publishDomainEvent: domainEvents.publish,
    readModel: () => readModel,
    setReadModel: (nextReadModel) => {
      readModel = nextReadModel;
    },
  });

  const prepareCommandState = makePrepareCommandState({
    threadStateHydrator,
    recoveredSourceThreadId: (command) =>
      readRecoveredQueueDraft(workspaceSql, command).pipe(
        Effect.map((draft) => draft?.sourceProposedPlan?.threadId),
      ),
  });
  const deletionFence = makeDeletionFence({
    threadDeletion,
    readModel: () => readModel,
  });
  yield* projectionPipeline.bootstrap;
  readModel = Option.isSome(operationalQueryOption)
    ? yield* operationalQueryOption.value.getStartupOperationalState()
    : readModel;
  rehydrateThreadTitleLocks([]);
  const startupSequence = readModel.snapshotSequence;
  const maintenance = yield* Effect.serviceOption(RuntimeMaintenanceGate);
  const maintenanceHeld = () => Option.isSome(maintenance) && maintenance.value.isClosed();
  const recoverQueuedPrompts = (threadId: ThreadId) =>
    enqueueQueuedPromptRecovery({
      admission: commandAdmission,
      readModel,
      threadId,
      worktreeReservations,
    });
  for (const thread of readModel.threads) {
    // A previous process's turn start is never resumed and may already have reached the
    // provider, so its gate is settled, not resent; the queue then flushes behind it.
    const orphanedStart = makeOrphanedPendingTurnStartCommand({
      thread,
      createdAt: new Date().toISOString(),
    });
    if (orphanedStart) {
      yield* commandAdmission.offer(
        {
          command: orphanedStart,
          payloadDigest: calculateCommandPayloadDigest(orphanedStart),
          result: yield* Deferred.make<{ sequence: number }, OrchestrationDispatchError>(),
          startedAtMs: Date.now(),
        },
        "internal",
      );
    }
    if (!maintenanceHeld()) yield* recoverQueuedPrompts(thread.id);
  }
  // A restarted runtime on trial holds its queued prompts until admission reopens (WP-4D).
  if (Option.isSome(maintenance))
    maintenance.value.onReopen(
      Effect.suspend(() =>
        Effect.forEach(readModel.threads, (thread) => recoverQueuedPrompts(thread.id), {
          discard: true,
        }),
      ).pipe(Effect.ignoreCause({ log: true })),
    );
  const worker = Effect.forever(
    commandAdmission.take.pipe(
      Effect.flatMap((envelope) =>
        commandSemaphore.withPermits(1)(
          prepareCommandState(envelope.command).pipe(
            Effect.andThen(deletionFence.assertAllows(envelope.command)),
            Effect.andThen(
              assertWorkspaceCommandAdmission(workspaceSql, worktreeReservations, envelope),
            ),
            Effect.matchEffect({
              onFailure: (error) => {
                if (
                  !Schema.is(OrchestrationCommandInvariantError)(error) ||
                  envelope.nativeWorkspaceOperationId
                ) {
                  return Deferred.fail(envelope.result, error as OrchestrationDispatchError).pipe(
                    Effect.asVoid,
                  );
                }
                return settlePreflightFailure({
                  receipts: commandReceiptRepository,
                  readModelSequence: readModel.snapshotSequence,
                  envelope,
                  error,
                });
              },
              onSuccess: () =>
                deletionFence.acquire(envelope.command).pipe(
                  Effect.flatMap((acquired) =>
                    !acquired
                      ? Effect.gen(function* () {
                          const invariant = new OrchestrationCommandInvariantError({
                            commandType: envelope.command.type,
                            detail: "A thread subtree is already being deleted.",
                          });
                          yield* settlePreflightFailure({
                            receipts: commandReceiptRepository,
                            readModelSequence: readModel.snapshotSequence,
                            envelope,
                            error: invariant,
                          });
                        })
                      : processEnvelope(envelope).pipe(
                          Effect.tap((accepted) =>
                            deletionFence.releaseAfterProcess(envelope.command, accepted),
                          ),
                          Effect.asVoid,
                        ),
                  ),
                ),
            }),
          ),
        ),
      ),
    ),
  );
  yield* Effect.forkScoped(worker);
  yield* Effect.forkScoped(
    projectionPipeline.backfillUsageContributions.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("usage contribution backfill failed", {
          cause: Cause.pretty(cause),
        }),
      ),
    ),
  );
  yield* Effect.logDebug("orchestration engine started").pipe(
    Effect.annotateLogs({ sequence: readModel.snapshotSequence }),
  );
  const getReadModel: OrchestrationEngineShape["getReadModel"] = () =>
    Effect.sync((): OrchestrationReadModel => readModel);
  const resolveThreadOwnership = makeThreadOwnershipResolver({
    serverEpoch,
    commandSemaphore,
    eventStore,
    readModel: () => readModel,
    hydrate:
      threadStateHydrator === null
        ? null
        : (threadId) => threadStateHydrator.load(threadId, "operational"),
  });
  const getCommandOutcome: NonNullable<OrchestrationEngineShape["getCommandOutcome"]> =
    makeCommandOutcomeQuery({
      serverEpoch,
      canonicalRevision: () => readModel.snapshotSequence,
      receipts: commandReceiptRepository,
      workspaceSql,
    });
  const readEvents: OrchestrationEngineShape["readEvents"] = (fromSequenceExclusive) =>
    eventStore.readFromSequence(fromSequenceExclusive);
  const readReplay: OrchestrationEngineShape["readReplay"] = (fromSequenceExclusive, limit) =>
    eventStore.readReplay(fromSequenceExclusive, limit);
  const readEventsByCommandId: OrchestrationEngineShape["readEventsByCommandId"] = (commandId) =>
    eventStore.readByCommandId!(commandId);
  const dispatch: OrchestrationEngineShape["dispatch"] = (command, options) =>
    Effect.gen(function* () {
      yield* guardMaintenanceThreadCommand(workspaceSql, command);
      if (Option.isSome(bootstrapRecipes)) {
        yield* validateBootstrapSubmissionIdentity({
          command,
          repository: bootstrapRecipes.value,
          ...(options?.bootstrapSubmission
            ? { bootstrapSubmission: options.bootstrapSubmission }
            : {}),
        });
      }
      const result = yield* Deferred.make<{ sequence: number }, OrchestrationDispatchError>();
      yield* commandAdmission.offer({
        ...(options?.metadataCommit ? { metadataCommit: options.metadataCommit } : {}),
        ...(options?.nativeOrganizationOperation
          ? { nativeOrganizationOperation: options.nativeOrganizationOperation }
          : {}),
        ...(options?.nativeWorkspaceOperationId
          ? { nativeWorkspaceOperationId: options.nativeWorkspaceOperationId }
          : {}),
        ...(options?.worktreeOperationId
          ? { worktreeOperationId: options.worktreeOperationId }
          : {}),
        ...(options?.expectedWorktreePath
          ? { expectedWorktreePath: options.expectedWorktreePath }
          : {}),
        ...(options?.expectedWorktreeIdentity
          ? { expectedWorktreeIdentity: options.expectedWorktreeIdentity }
          : {}),
        command,
        payloadDigest: calculateCommandPayloadDigest(command),
        result,
        startedAtMs: Date.now(),
      });
      return yield* withCommandAdmissionDeadline(Deferred.await(result), {
        queue: "orchestration",
        deadlineMs: ORCHESTRATION_COMMAND_DEADLINE_MS,
      });
    });
  const engine: OrchestrationEngineShape = {
    withWorkspaceBarrier: (effect) => commandSemaphore.withPermits(1)(effect),
    serverEpoch,
    startupSequence,
    threadDeletion,
    getCommandOutcome,
    getReadModel,
    resolveThreadOwnership,
    readEvents,
    readEventsByCommandId,
    readReplay,
    openDeliveryLiveCapture: domainEvents.openDeliveryCapture,
    oldestReactorCursor: domainEvents.oldestOpenCursor,
    ...(threadStateHydrator === null || Option.isNone(operationalQueryOption)
      ? {}
      : makeReadModelResidencyApi({
          hydrator: threadStateHydrator,
          residency,
          query: operationalQueryOption.value,
          commandSemaphore,
          workspaceSql,
          threadDeletion,
          readModel: () => readModel,
          nowMs: residencyConfig.nowMs,
        })),
    dispatch,
    get streamDomainEvents(): OrchestrationEngineShape["streamDomainEvents"] {
      return domainEvents.streamGeneral();
    },
  };

  yield* installOrchestrationEngineToolDispatchers({
    browser,
    computerUse,
    computerUseActivity,
    engine,
    fileSystem,
    kanban,
    notes,
    path,
    projectionCatalogQuery,
    serverConfig,
    serverSettingsService,
    threadDelegationRepository,
    threadWatchRepository,
    visibleBrowser,
  });

  return engine satisfies OrchestrationEngineShape;
});

export const OrchestrationEngineLive = Layer.effect(
  OrchestrationEngineService,
  makeOrchestrationEngine,
).pipe(
  Layer.provide(WorkspaceIsolationSelectionLive),
  Layer.provide(BrowserManagerLive),
  Layer.provide(VisibleBrowserControlLive),
  Layer.provide(ThreadDelegationRepositoryLive),
  Layer.provide(ProjectionThreadWatchRepositoryLive),
  Layer.provide(ThreadRetentionRepositoryLive),
  Layer.provide(ThreadDeletionLive),
);
