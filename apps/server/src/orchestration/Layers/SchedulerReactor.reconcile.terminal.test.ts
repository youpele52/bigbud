import {
  AutomationId,
  AutomationRunId,
  CheckpointRef,
  CommandId,
  CorrelationId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
} from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { AutomationScheduleRepository } from "../../persistence/Services/AutomationScheduleRepository.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { insertProjectionThreadParent } from "../../persistence/Layers/ProjectionThread.test.helpers.ts";
import {
  handleAutomationTerminalEvent,
  makeLoadScheduleKind,
} from "./SchedulerReactor.reconcile.ts";
import {
  clearAutomationTables,
  reconcileLayer,
} from "./SchedulerReactor.reconcile.test.helpers.ts";

const reconcileTestLayer = it.layer(reconcileLayer);

reconcileTestLayer("SchedulerReactor reconciliation terminal events", (it) => {
  it.effect("completes runs from assistant message-sent terminal events", () =>
    Effect.gen(function* () {
      yield* clearAutomationTables;
      const repository = yield* AutomationScheduleRepository;
      const projectionTurnRepository = yield* ProjectionTurnRepository;
      const automationId = AutomationId.make("auto-message-sent");
      const threadId = ThreadId.make("thread-message-sent");
      const messageId = MessageId.make("msg-message-sent");
      const turnId = TurnId.make("turn-message-sent");
      const eventId = EventId.make("event-message-sent");

      yield* repository.create({
        automationId,
        projectId: ProjectId.make("project-message-sent"),
        targetThreadId: threadId,
        title: "Message sent",
        prompt: "Run",
        scheduleKind: "custom",
        scheduleLabel: "Hourly",
        cronExpression: "0 * * * *",
        timezone: "UTC",
        runAt: null,
        nextRunAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunStarted({
        runId: AutomationRunId.make("run-message-sent"),
        automationId,
        threadId,
        messageId,
        commandId: CommandId.make("cmd-message-sent"),
        triggerKind: "scheduled",
        scheduledFor: "2026-06-16T10:00:00.000Z",
        startedAt: "2026-06-16T10:00:00.000Z",
      });
      yield* repository.recordRunDispatched({
        runId: AutomationRunId.make("run-message-sent"),
        dispatchedAt: "2026-06-16T10:00:01.000Z",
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
        assistantMessageId: MessageId.make("assistant-message-sent"),
        state: "completed",
        requestedAt: "2026-06-16T10:00:01.000Z",
        startedAt: "2026-06-16T10:00:01.000Z",
        completedAt: "2026-06-16T10:05:00.000Z",
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("refs/checkpoint/message-sent"),
        checkpointStatus: "ready",
        checkpointFiles: [],
      });

      yield* handleAutomationTerminalEvent({
        repository,
        projectionTurnRepository,
        loadScheduleKind: makeLoadScheduleKind(repository),
        event: {
          sequence: 1,
          eventId,
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: "2026-06-16T10:05:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: CorrelationId.make("cmd-message-sent"),
          metadata: {},
          type: "thread.message-sent",
          payload: {
            threadId,
            turnId,
            messageId: MessageId.make("assistant-message-sent"),
            role: "assistant",
            text: "Done",
            streaming: false,
            createdAt: "2026-06-16T10:05:00.000Z",
            updatedAt: "2026-06-16T10:05:00.000Z",
          },
        },
      });

      const runs = yield* repository.listRuns({ automationId, limit: 1 });
      assert.strictEqual(runs[0]?.status, "finished");
      assert.strictEqual(runs[0]?.providerTerminalEventId, eventId);
    }),
  );
});
