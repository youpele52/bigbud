import { type OrchestrationEvent, OrchestrationEvent as EventSchema } from "@bigbud/contracts";
import { Effect, Logger, Option, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { orchestrationSequenceFrontierSql } from "../../persistence/OrchestrationSequenceFrontier.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectionBaselineRepository } from "../../persistence/Services/ProjectionBaselines.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { PROJECTION_BASELINE_SEALED_DETAIL } from "./ProjectionPipeline.baseline.ts";

export const sealTestAt = "2026-08-03T00:00:00.000Z";

const decodeEvent = Schema.decodeUnknownSync(EventSchema);
let counter = 0;

/** Appends one event and projects it, as the engine does. */
export const applyEvent = Effect.fn("applyEvent")(function* (
  type: OrchestrationEvent["type"],
  aggregateId: string,
  payload: unknown,
) {
  counter += 1;
  const { sequence: _sequence, ...event } = decodeEvent({
    sequence: 0,
    type,
    eventId: `seal-event-${counter}`,
    aggregateKind: type.startsWith("project.") ? "project" : "thread",
    aggregateId,
    occurredAt: sealTestAt,
    commandId: `seal-command-${counter}`,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload,
  });
  const appended = yield* (yield* OrchestrationEventStore).append(event);
  yield* (yield* OrchestrationProjectionPipeline).projectEvent(appended);
  return appended;
});

export const createProject = (projectId: string) =>
  applyEvent("project.created", projectId, {
    projectId,
    title: `Title of ${projectId}`,
    workspaceRoot: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: sealTestAt,
    updatedAt: sealTestAt,
  });

export const createThread = (threadId: string, projectId: string, extra: object = {}) =>
  applyEvent("thread.created", threadId, {
    threadId,
    projectId,
    title: `Title of ${threadId}`,
    modelSelection: { provider: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    branch: null,
    worktreePath: null,
    createdAt: sealTestAt,
    updatedAt: sealTestAt,
    ...extra,
  });

/** Requests a baseline at the frontier; reports how it was accepted, or `null` if it was not. */
export const requestBaseline = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly sequence: number }>`
    SELECT ${orchestrationSequenceFrontierSql(sql)} AS sequence`;
  const target = rows[0]!.sequence;
  const pipeline = yield* OrchestrationProjectionPipeline;
  yield* Effect.exit(pipeline.ensureVerifiedBaselineThroughWithoutCompaction!(target));
  const latest = Option.getOrUndefined(
    yield* (yield* ProjectionBaselineRepository).latestVerified(),
  );
  if (latest?.sequence !== target) return null;
  return latest.verificationDetail === PROJECTION_BASELINE_SEALED_DETAIL ? "sealed" : "replayed";
});

/** How the newest verified baseline was accepted. */
export const latestBaselineDetail = (sql: SqlClient.SqlClient) =>
  sql<{ readonly detail: string | null }>`SELECT verification_detail AS detail
    FROM projection_baselines WHERE verification_status = 'verified'
    ORDER BY sequence DESC LIMIT 1`.pipe(
    Effect.map((rows) => (rows[0] ? (rows[0].detail ?? "replayed") : null)),
  );

/** Collects log messages as JSON text. */
export const captureLogs = () => {
  const lines: Array<string> = [];
  return {
    lines,
    layer: Logger.layer([Logger.make(({ message }) => void lines.push(JSON.stringify(message)))]),
  };
};
