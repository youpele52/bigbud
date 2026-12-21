/**
 * `create_thread`: delegate a task to a new tributary thread. Every derived command uses the
 * delegation's `createdAt`, so a retried invocation dispatches identical commands (AC9). An
 * optional agent `modelSelection` is decided once and never fails the delegation (Goal 11).
 *
 * @module ThreadOrchestrationTools.createThread
 */
import {
  CommandId,
  MessageId,
  ModelSelection,
  ProjectId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { Effect, Option, Schema } from "effect";

import {
  ensureOrchestrationProjectState,
  type OrchestrationEngineShape,
  getOrchestrationThread,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { resolveThreadWorkflowStatus } from "../orchestration/ThreadWorkflowStatus.logic.ts";
import type { ThreadDelegationRepositoryShape } from "../persistence/Services/ThreadDelegations.ts";
import type { ProjectionThreadWatchRepositoryShape } from "../persistence/Services/ProjectionThreadWatches.ts";
import type { ThreadToolModelSources } from "./ThreadOrchestrationToolDispatcher.ts";
import type { ThreadCoordinationDeps } from "./ThreadCoordinationConfirmation.ts";
import { admitThreadAssignment } from "./ThreadAssignmentGate.ts";
import {
  isWorkspaceFallbackAuthority,
  type WorkspaceFallbackAuthority,
} from "../workspace-access/WorkspaceFallback.authority.ts";
import { requireThreadCoordinationAccess } from "./ThreadOrchestrationTools.access.ts";
import {
  decisionRecord,
  decisionThreadModel,
  modelChoiceResultFields,
  readStoredModelDecision,
  resolveDelegationModelDecision,
  startDelegatedFirstTurn,
} from "./ThreadOrchestrationTools.createThread.modelChoice.ts";
import { resolveDelegatedChildTarget } from "./ThreadOrchestrationTools.modelChoice.context.ts";
import {
  buildInitialDelegationPrompt,
  delegationError,
  initialDelegationOrigin,
  notifyDelegationLinked,
  stableThreadToolId,
} from "./ThreadOrchestrationTools.origins.ts";

export const createThreadViaOrchestration = Effect.fn("createThreadViaOrchestration")(
  function* (input: {
    readonly orchestrationEngine: OrchestrationEngineShape;
    readonly threadDelegationRepository: ThreadDelegationRepositoryShape;
    readonly projectionThreadWatchRepository: ProjectionThreadWatchRepositoryShape;
    /** Cross-project confirmation handles; absent means foreign-project creates are refused. */
    readonly coordination?: ThreadCoordinationDeps | undefined;
    readonly callerThreadId: ThreadId;
    readonly sourceMessageId: MessageId;
    readonly invocationId: string;
    readonly title: string;
    readonly task: string;
    readonly projectId?: ProjectId;
    readonly watchForCompletion: boolean;
    /** Raw agent request (Goal 11); absent means today's behavior exactly. */
    readonly modelSelection?: unknown;
    readonly modelSources?: ThreadToolModelSources | null;
    /** Server-minted capability fallback; never derived from tool arguments. */
    readonly serverAuthority?: WorkspaceFallbackAuthority;
  }) {
    const title = input.title.trim();
    const task = input.task.trim();
    const invocationId = input.invocationId.trim();
    if (title.length === 0 || title.length > 200) {
      return yield* Effect.fail(new Error("Thread title must be between 1 and 200 characters."));
    }
    if (task.length === 0 || task.length > 32_000) {
      return yield* Effect.fail(new Error("Thread task must be between 1 and 32000 characters."));
    }
    if (invocationId.length === 0) {
      return yield* Effect.fail(new Error("Invocation ID is required."));
    }

    const callerThread = yield* getOrchestrationThread(
      input.orchestrationEngine,
      input.callerThreadId,
    );
    if (!callerThread || callerThread.deletedAt !== null) {
      return yield* Effect.fail(new Error("Caller thread was not found."));
    }
    if (callerThread.deletingAt) {
      return yield* Effect.fail(new Error("Caller thread is being deleted."));
    }
    const callerModelSelection = callerThread.modelSelection;
    if (!Schema.is(ModelSelection)(callerModelSelection)) {
      return yield* Effect.fail(
        new Error("The caller's provider is no longer available for delegation."),
      );
    }
    const targetProjectId = input.projectId ?? callerThread.projectId;
    // An idle target project is not in the startup read model; hydrate it (F-P8-2).
    const targetProject = yield* ensureOrchestrationProjectState(
      input.orchestrationEngine,
      targetProjectId,
    );
    if (!targetProject || targetProject.deletedAt !== null) {
      return yield* Effect.fail(new Error(`Project '${targetProjectId}' was not found.`));
    }
    if (targetProject.deletingAt) {
      return yield* Effect.fail(new Error(`Project '${targetProjectId}' is being deleted.`));
    }

    const assignment = yield* admitThreadAssignment({
      kind: "create",
      callerThreadId: callerThread.id,
      callerProjectId: callerThread.projectId,
      projectId: targetProjectId,
      sourceMessageId: input.sourceMessageId,
      invocationId,
      task,
      title,
      watchForCompletion: input.watchForCompletion,
      modelSelection: input.modelSelection,
    });
    const sourceMessageId = assignment
      ? MessageId.make(assignment.slot.sourceId)
      : input.sourceMessageId;
    const invocation = {
      callerThreadId: input.callerThreadId,
      sourceMessageId,
      invocationId: assignment?.slot.invocationId ?? invocationId,
    };
    const identity =
      assignment?.slot.assignmentId ??
      `${input.callerThreadId}\n${input.sourceMessageId}\n${invocationId}`;
    const delegationId = stableThreadToolId("delegation", identity);
    const childThreadId = ThreadId.make(stableThreadToolId("thread", identity));
    const childTurnId = TurnId.make(stableThreadToolId("turn", identity));
    const now = new Date().toISOString();
    const existing = yield* input.threadDelegationRepository
      .getByInvocation(invocation)
      .pipe(Effect.mapError(delegationError));
    // An existing delegation replays with no confirmation, but only for its own project: a
    // retry naming another project would otherwise create there without the gate.
    if (Option.isSome(existing) && existing.value.targetProjectId !== targetProjectId) {
      return yield* Effect.fail(
        new Error("This create_thread invocation already targets a different project."),
      );
    }
    if (Option.isNone(existing) && assignment?.slot.deliveredAt) {
      return yield* Effect.fail(new Error("The assigned worker is no longer available."));
    }
    // A refused create reserves nothing.
    if (
      Option.isNone(existing) &&
      !assignment &&
      !isWorkspaceFallbackAuthority(input.serverAuthority, input.callerThreadId, targetProjectId)
    ) {
      const access = yield* requireThreadCoordinationAccess({
        ...input,
        mode: "write",
        callerThread,
        targetProjectId,
        acceptProjectReference: true,
      });
      if (access.kind !== "allowed") return access.result;
    }
    const delegation = Option.isSome(existing)
      ? existing.value
      : yield* input.threadDelegationRepository
          .reserve({
            delegationId,
            ...invocation,
            parentDelegationId: null,
            rootDelegationId: delegationId,
            depth: 0,
            targetKind: "project",
            targetProjectId,
            targetCanonicalWorkspace: null,
            childThreadId,
            childTurnId,
            createdProjectId: null,
            createdAt: now,
            updatedAt: now,
          })
          .pipe(Effect.mapError(delegationError));
    if (assignment && delegation.childThreadId !== assignment.slot.workerId) {
      return yield* Effect.fail(new Error("Invocation already belongs to a different worker."));
    }
    // Retries must dispatch byte-identical commands; a fresh clock would conflict on replay.
    const createdAt = delegation.createdAt;

    const child = yield* getOrchestrationThread(
      input.orchestrationEngine,
      delegation.childThreadId,
    );
    if (delegation.state === "completed" || delegation.state === "watch_armed") {
      if (assignment) yield* assignment.delivered;
      const stored = readStoredModelDecision(delegation.resultJson);
      return {
        accepted: true,
        replayed: true,
        childThreadId: delegation.childThreadId,
        childTurnId: delegation.childTurnId,
        observedStatus: child ? resolveThreadWorkflowStatus(child) : null,
        ...(stored !== undefined ? modelChoiceResultFields(stored) : {}),
      } as const;
    }

    const parentThread = {
      threadId: callerThread.id,
      title: callerThread.title,
      projectId: callerThread.projectId,
    } as const;
    const provenance = buildInitialDelegationPrompt({
      parent: {
        id: callerThread.id,
        title: callerThread.title,
        projectId: callerThread.projectId,
      },
      delegationId: delegation.delegationId,
      task,
    });

    const updateState = (
      state: Parameters<ThreadDelegationRepositoryShape["updateState"]>[0]["state"],
    ) =>
      input.threadDelegationRepository
        .updateState({
          delegationId: delegation.delegationId,
          state,
          updatedAt: new Date().toISOString(),
        })
        .pipe(Effect.mapError(delegationError));

    const callerExecutionTargets =
      targetProjectId === callerThread.projectId
        ? {
            providerRuntimeExecutionTargetId: callerThread.providerRuntimeExecutionTargetId,
            workspaceExecutionTargetId: callerThread.workspaceExecutionTargetId,
            executionTargetId: callerThread.executionTargetId,
          }
        : {};
    const storedDecision = yield* resolveDelegationModelDecision({
      repository: input.threadDelegationRepository,
      delegation,
      identity,
      request: input.modelSelection,
      sources: input.modelSources,
      trunk: callerModelSelection,
      existingChildSelection: Schema.is(ModelSelection)(child?.modelSelection)
        ? child.modelSelection
        : undefined,
      target: resolveDelegatedChildTarget(targetProject, callerExecutionTargets),
    });
    const decision = "modelDecision" in storedDecision ? storedDecision.modelDecision : undefined;
    const selectedModel =
      "modelDecision" in storedDecision
        ? decisionThreadModel(storedDecision.modelDecision)
        : storedDecision.inheritedModelSelection;

    yield* updateState("project_resolved");
    if (assignment) yield* assignment.pickup;
    const createResult = yield* input.orchestrationEngine
      .dispatch({
        type: "thread.create",
        commandId: CommandId.make(stableThreadToolId("command", `${identity}:create`)),
        threadId: delegation.childThreadId,
        projectId: targetProjectId,
        title,
        purpose: "standard",
        ...callerExecutionTargets,
        modelSelection: selectedModel,
        ...(selectedModel.provider === callerModelSelection.provider &&
        callerThread.providerModeSelection
          ? { providerModeSelection: callerThread.providerModeSelection }
          : {}),
        runtimeMode: callerThread.runtimeMode,
        interactionMode: callerThread.interactionMode,
        branch: null,
        worktreePath: null,
        parentThread,
        createdAt,
      })
      .pipe(Effect.mapError(delegationError));
    yield* updateState("thread_accepted");
    yield* notifyDelegationLinked(
      input,
      delegation,
      targetProjectId,
      title,
      createdAt,
      decision === undefined
        ? undefined
        : {
            requested: decisionRecord(decision).requested,
            status: decisionRecord(decision).status,
          },
    );
    const prompt = {
      messageId: sourceMessageId,
      text: provenance,
      originSegments: [initialDelegationOrigin({ parent: callerThread, task })],
    };
    if (assignment) yield* assignment.pickup;
    const turnResult =
      decision === undefined
        ? yield* input.orchestrationEngine
            .dispatch({
              type: "thread.turn.start",
              commandId: CommandId.make(stableThreadToolId("command", `${identity}:turn`)),
              threadId: delegation.childThreadId,
              message: { ...prompt, role: "user", attachments: [] },
              modelSelection: selectedModel,
              runtimeMode: callerThread.runtimeMode,
              interactionMode: callerThread.interactionMode,
              createdAt,
            })
            .pipe(Effect.mapError(delegationError))
        : yield* startDelegatedFirstTurn({
            orchestrationEngine: input.orchestrationEngine,
            decision,
            identity,
            childThreadId: delegation.childThreadId,
            createdAt,
            callerThread,
            prompt,
          });
    if (input.watchForCompletion) {
      yield* input.projectionThreadWatchRepository
        .addActiveWatch({
          watcherThreadId: input.callerThreadId,
          watchedThreadId: delegation.childThreadId,
          watchedThreadTitle: title,
          sourceMessageId,
          createdAt,
        })
        .pipe(
          Effect.mapError(delegationError),
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* input.threadDelegationRepository
                .storeResult({
                  delegationId: delegation.delegationId,
                  // Keep the decision so a retry reuses it rather than re-deciding.
                  resultJson: JSON.stringify(storedDecision),
                  errorJson: JSON.stringify({ message: error.message }),
                  updatedAt: new Date().toISOString(),
                })
                .pipe(Effect.mapError(delegationError));
              yield* updateState("failed");
              return yield* Effect.fail(error);
            }),
          ),
        );
      yield* updateState("watch_armed");
    } else {
      yield* updateState("turn_accepted");
    }
    const result = {
      accepted: true,
      replayed: false,
      childThreadId: delegation.childThreadId,
      childTurnId: delegation.childTurnId,
      createSequence: createResult.sequence,
      turnSequence: turnResult.sequence,
      watchForCompletion: input.watchForCompletion,
    } as const;
    yield* input.threadDelegationRepository
      .storeResult({
        delegationId: delegation.delegationId,
        resultJson: JSON.stringify({ ...result, ...storedDecision }),
        errorJson: null,
        updatedAt: new Date().toISOString(),
      })
      .pipe(Effect.mapError(delegationError));
    yield* updateState("completed");
    if (assignment) yield* assignment.delivered;
    const updatedChild = yield* getOrchestrationThread(
      input.orchestrationEngine,
      delegation.childThreadId,
    );
    return {
      ...result,
      observedStatus: updatedChild ? resolveThreadWorkflowStatus(updatedChild) : null,
      ...(decision !== undefined ? modelChoiceResultFields(decision) : {}),
    } as const;
  },
  Effect.scoped,
);
