import {
  AutomationId,
  AutomationRunId,
  CheckpointRef,
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { AutomationScheduleRepository } from "../../persistence/Services/AutomationScheduleRepository.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { insertProjectionThreadParent } from "../../persistence/Layers/ProjectionThread.test.helpers.ts";
import type { OrchestrationEngineShape } from "../Services/OrchestrationEngine.ts";
import { createEmptyReadModel } from "../projectorReadModel.ts";
import {
  makeLoadScheduleKind,
  reconcileStartedAutomationRuns,
} from "./SchedulerReactor.reconcile.ts";
import {
  clearAutomationTables,
  reconcileLayer,
} from "./SchedulerReactor.reconcile.test.helpers.ts";

const reconcileTestLayer = it.layer(reconcileLayer);

reconcileTestLayer("SchedulerReactor reconciliation", (it) => {
  it.effect("redispatches runs that were started but never dispatched", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const projectionTurnRepository = yield* ProjectionTurnRepository;
      const automationId = AutomationId.make("auto-redispatch");
      const threadId = ThreadId.make("thread-redispatch");
      const messageId = MessageId.make("msg-redispatch");
      const runId = AutomationRunId.make("run-redispatch");

      yield* repository.create({
        automationId,
        projectId: ProjectId.make("project-redispatch"),
        targetThreadId: threadId,
        title: "Redispatch",
        prompt: "Recover after crash",
        scheduleKind: "custom",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        runAt: null,
        nextRunAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId,
        automationId,
        threadId,
        messageId,
        commandId: CommandId.make("cmd-redispatch"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: new Date().toISOString(),
      });

      const dispatchCount = yield* Ref.make(0);
      const orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch" | "getReadModel"> = {
        getReadModel: () => Effect.succeed(createEmptyReadModel(new Date().toISOString())),
        dispatch: () =>
          Ref.update(dispatchCount, (count) => count + 1).pipe(Effect.as({ sequence: 1 })),
      };

      yield* reconcileStartedAutomationRuns({
        repository,
        projectionTurnRepository,
        orchestrationEngine: orchestrationEngine as unknown as OrchestrationEngineShape,
        staleRunTimeoutMs: 60_000,
        limit: 10,
        loadScheduleKind: makeLoadScheduleKind(repository),
      });

      assert.strictEqual(yield* Ref.get(dispatchCount), 1);

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.notStrictEqual(runs[0]?.dispatchedAt, null);
    }),
  );

  it.effect("marks stale dispatched runs as failed", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const projectionTurnRepository = yield* ProjectionTurnRepository;
      const automationId = AutomationId.make("auto-stale");
      const threadId = ThreadId.make("thread-stale");
      const runId = AutomationRunId.make("run-stale");
      const startedAt = new Date(Date.now() - 120_000).toISOString();

      yield* repository.create({
        automationId,
        projectId: ProjectId.make("project-stale"),
        targetThreadId: threadId,
        title: "Stale",
        prompt: "Timeout",
        scheduleKind: "custom",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        runAt: null,
        nextRunAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId,
        automationId,
        threadId,
        messageId: MessageId.make("msg-stale"),
        commandId: CommandId.make("cmd-stale"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt,
      });
      yield* repository.recordRunDispatched({
        runId,
        dispatchedAt: startedAt,
      });

      yield* reconcileStartedAutomationRuns({
        repository,
        projectionTurnRepository,
        orchestrationEngine: {
          dispatch: () => Effect.die("should not redispatch"),
        } as unknown as OrchestrationEngineShape,
        staleRunTimeoutMs: 60_000,
        limit: 10,
        loadScheduleKind: makeLoadScheduleKind(repository),
      });

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.strictEqual(runs[0]?.status, "failed");
      assert.ok(runs[0]?.errorMessage?.includes("timed out"));
    }),
  );

  it.effect("completes started runs when the projection turn is already finished", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const projectionTurnRepository = yield* ProjectionTurnRepository;
      const automationId = AutomationId.make("auto-projection-complete");
      const threadId = ThreadId.make("thread-projection-complete");
      const messageId = MessageId.make("msg-projection-complete");
      const turnId = TurnId.make("turn-projection-complete");
      const runId = AutomationRunId.make("run-projection-complete");

      yield* repository.create({
        automationId,
        projectId: ProjectId.make("project-projection-complete"),
        targetThreadId: threadId,
        title: "Projection",
        prompt: "Finish via reconcile",
        scheduleKind: "custom",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        runAt: null,
        nextRunAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId,
        automationId,
        threadId,
        messageId,
        commandId: CommandId.make("cmd-projection-complete"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: new Date().toISOString(),
      });
      yield* repository.recordRunDispatched({
        runId,
        dispatchedAt: new Date().toISOString(),
      });
      yield* insertProjectionThreadParent({
        sql: yield* SqlClient.SqlClient,
        threadId,
      });
      yield* projectionTurnRepository.upsertByTurnId({
        turnId,
        threadId,
        pendingMessageId: messageId,
        sourceProposedPlanThreadId: null,
        sourceProposedPlanId: null,
        assistantMessageId: null,
        state: "completed",
        requestedAt: "2026-06-16T10:00:01.000Z",
        startedAt: "2026-06-16T10:00:01.000Z",
        completedAt: "2026-06-16T10:05:00.000Z",
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("refs/checkpoint/reconcile"),
        checkpointStatus: "ready",
        checkpointFiles: [],
      });

      yield* reconcileStartedAutomationRuns({
        repository,
        projectionTurnRepository,
        orchestrationEngine: {
          dispatch: () => Effect.die("should not redispatch"),
        } as unknown as OrchestrationEngineShape,
        staleRunTimeoutMs: 3_600_000,
        limit: 10,
        loadScheduleKind: makeLoadScheduleKind(repository),
      });

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.strictEqual(runs[0]?.status, "finished");
    }),
  );

  it.effect("marks runs failed when the projection turn ended in error", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const projectionTurnRepository = yield* ProjectionTurnRepository;
      const automationId = AutomationId.make("auto-projection-error");
      const threadId = ThreadId.make("thread-projection-error");
      const messageId = MessageId.make("msg-projection-error");
      const turnId = TurnId.make("turn-projection-error");
      const runId = AutomationRunId.make("run-projection-error");

      yield* repository.create({
        automationId,
        projectId: ProjectId.make("project-projection-error"),
        targetThreadId: threadId,
        title: "Projection error",
        prompt: "Fail via reconcile",
        scheduleKind: "custom",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        runAt: null,
        nextRunAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId,
        automationId,
        threadId,
        messageId,
        commandId: CommandId.make("cmd-projection-error"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: new Date().toISOString(),
      });
      yield* repository.recordRunDispatched({
        runId,
        dispatchedAt: new Date().toISOString(),
      });
      yield* insertProjectionThreadParent({
        sql: yield* SqlClient.SqlClient,
        threadId,
      });
      yield* projectionTurnRepository.upsertByTurnId({
        turnId,
        threadId,
        pendingMessageId: messageId,
        sourceProposedPlanThreadId: null,
        sourceProposedPlanId: null,
        assistantMessageId: null,
        state: "error",
        requestedAt: "2026-06-16T10:00:01.000Z",
        startedAt: "2026-06-16T10:00:01.000Z",
        completedAt: "2026-06-16T10:05:00.000Z",
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("refs/checkpoint/error"),
        checkpointStatus: "error",
        checkpointFiles: [],
      });

      yield* reconcileStartedAutomationRuns({
        repository,
        projectionTurnRepository,
        orchestrationEngine: {
          dispatch: () => Effect.die("should not redispatch"),
        } as unknown as OrchestrationEngineShape,
        staleRunTimeoutMs: 3_600_000,
        limit: 10,
        loadScheduleKind: makeLoadScheduleKind(repository),
      });

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.strictEqual(runs[0]?.status, "failed");
      assert.ok(runs[0]?.errorMessage?.includes("error"));
    }),
  );
});
