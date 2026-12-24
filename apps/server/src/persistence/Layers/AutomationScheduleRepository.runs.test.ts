import {
  AutomationId,
  AutomationRunId,
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { SqlitePersistenceMemory } from "./Sqlite.ts";
import { AutomationScheduleRepositoryLive } from "./AutomationScheduleRepository.ts";
import { AutomationScheduleRepository } from "../Services/AutomationScheduleRepository.ts";
import { insertProjectionThreadParent } from "./ProjectionThread.test.helpers.ts";

const baseLayer = Layer.mergeAll(NodeServices.layer, SqlitePersistenceMemory);
const repositoryLayer = AutomationScheduleRepositoryLive.pipe(Layer.provideMerge(baseLayer));
const runsTestLayer = it.layer(repositoryLayer);

const clearAutomationTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM automation_runs`;
  yield* sql`DELETE FROM automation_schedules`;
});

const createSchedule = (automationId: AutomationId, threadId: ThreadId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* insertProjectionThreadParent({ sql, threadId });
    const repository = yield* AutomationScheduleRepository;
    yield* repository.create({
      automationId,
      projectId: ProjectId.make("project-runs"),
      targetThreadId: threadId,
      title: "Runs",
      prompt: "Test",
      scheduleKind: "custom",
      scheduleLabel: "Hourly",
      cronExpression: "0 * * * *",
      timezone: "UTC",
      runAt: null,
      nextRunAt: "2026-06-16T10:00:00.000Z",
    });
  });

runsTestLayer("AutomationScheduleRepository runs", (it) => {
  it.effect("listStartedRuns returns only in-flight runs", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const automationId = AutomationId.make("auto-started-runs");
      const threadId = ThreadId.make("thread-started-runs");

      yield* createSchedule(automationId, threadId);

      yield* repository.recordRunStarted({
        runId: AutomationRunId.make("run-started"),
        automationId,
        threadId,
        messageId: MessageId.make("msg-started"),
        commandId: CommandId.make("cmd-started"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId: AutomationRunId.make("run-finished"),
        automationId,
        threadId,
        messageId: MessageId.make("msg-finished"),
        commandId: CommandId.make("cmd-finished"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T11:00:00.000Z",
        startedAt: "2026-06-16T11:00:00.000Z",
      });
      yield* repository.recordRunFinished({
        runId: AutomationRunId.make("run-finished"),
        finishedAt: "2026-06-16T11:05:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId: AutomationRunId.make("run-failed"),
        automationId,
        threadId,
        messageId: MessageId.make("msg-failed"),
        commandId: CommandId.make("cmd-failed"),
        triggerKind: "manual",
        scheduledFor: null,
        startedAt: "2026-06-16T12:00:00.000Z",
      });
      yield* repository.recordRunFailed({
        runId: AutomationRunId.make("run-failed"),
        finishedAt: "2026-06-16T12:01:00.000Z",
        errorMessage: "Dispatch failed",
      });

      const startedRuns = yield* repository.listStartedRuns({ limit: 10 });
      assert.strictEqual(startedRuns.length, 1);
      assert.strictEqual(startedRuns[0]?.runId, AutomationRunId.make("run-started"));
    }),
  );

  it.effect("getStartedRunByMessageId finds the active run for a message", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const automationId = AutomationId.make("auto-by-message");
      const threadId = ThreadId.make("thread-by-message");
      const messageId = MessageId.make("msg-by-message");

      yield* createSchedule(automationId, threadId);
      yield* repository.recordRunStarted({
        runId: AutomationRunId.make("run-by-message"),
        automationId,
        threadId,
        messageId,
        commandId: CommandId.make("cmd-by-message"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: "2026-06-16T10:00:00.000Z",
      });

      const found = yield* repository.getStartedRunByMessageId({ messageId });
      assert.ok(Option.isSome(found));
      assert.strictEqual(found.value.messageId, messageId);

      yield* repository.recordRunFinished({
        runId: AutomationRunId.make("run-by-message"),
        finishedAt: "2026-06-16T10:05:00.000Z",
      });

      const afterFinish = yield* repository.getStartedRunByMessageId({ messageId });
      assert.ok(Option.isNone(afterFinish));
    }),
  );

  it.effect("recordRunFailed stores the error message and terminal status", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const automationId = AutomationId.make("auto-failed-run");
      const threadId = ThreadId.make("thread-failed-run");
      const runId = AutomationRunId.make("run-failed-run");

      yield* createSchedule(automationId, threadId);
      yield* repository.recordRunStarted({
        runId,
        automationId,
        threadId,
        messageId: MessageId.make("msg-failed-run"),
        commandId: CommandId.make("cmd-failed-run"),
        triggerKind: "manual",
        scheduledFor: null,
        startedAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunFailed({
        runId,
        finishedAt: "2026-06-16T10:01:00.000Z",
        errorMessage: "Provider rejected the turn",
      });

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.strictEqual(runs[0]?.status, "failed");
      assert.strictEqual(runs[0]?.errorMessage, "Provider rejected the turn");
      assert.strictEqual(runs[0]?.finishedAt, "2026-06-16T10:01:00.000Z");
    }),
  );
});
