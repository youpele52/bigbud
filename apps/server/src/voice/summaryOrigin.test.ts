import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { insertProjectionThreadParent } from "../persistence/Layers/ProjectionThread.test.helpers.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { makeSummaryOriginResolver } from "./summaryOrigin.ts";

const threadId = ThreadId.make("summary-thread");
const createdAt = "2026-09-01T12:00:00.000Z";
const modelSelection = {
  provider: "opencodeV2",
  model: "original",
  subProviderID: "router",
  options: { variant: "high" },
} as const;
const input = { threadId, turnId: "turn", sessionEpoch: 5, text: "First.\n\nSecond. " };
const request = { threadId, messageId: "prompt", createdAt, modelSelection };
const settlement = {
  threadId,
  turnId: "turn",
  sessionEpoch: 5,
  outcome: "completed",
  completedAt: createdAt,
};

const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  // The composer now points at codex, not the original route.
  yield* insertProjectionThreadParent({ sql, threadId });
  yield* sql`INSERT INTO projection_turns
    (thread_id, turn_id, pending_message_id, state, terminal_outcome, requested_at, completed_at,
      checkpoint_files_json, usage_provider, usage_model, usage_interaction_mode)
    VALUES (${threadId}, 'turn', 'prompt', 'completed', 'completed', ${createdAt}, ${createdAt},
      '[]', 'opencodeV2', 'original', 'default')`;
  for (const [id, role, text] of [
    ["prompt", "user", "Question"],
    ["z", "assistant", "First.<AUTOMATION_REQUEST>hidden\ntext</automation_request>"],
    ["a", "assistant", "Second. <automation_request>unfinished"],
  ] as const) {
    yield* sql`INSERT INTO projection_thread_messages
      (thread_id, message_id, turn_id, role, text, is_streaming, created_at, updated_at,
        observable_token_count, observable_estimator_version)
      VALUES (${threadId}, ${id}, 'turn', ${role}, ${text}, 0, ${createdAt}, ${createdAt}, 3, 'observable-text-v1')`;
  }
  const append = (
    version: number,
    type: string,
    payload: unknown,
  ) => sql`INSERT INTO orchestration_events
    (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
      actor_kind, payload_json, metadata_json)
    VALUES (${`event-${version}`}, 'thread', ${threadId}, ${version}, ${type}, ${createdAt},
      'user', ${JSON.stringify(payload)}, '{}')`;
  yield* append(1, "thread.turn-start-requested", request);
  yield* append(2, "thread.turn-settled", settlement);
  const resolve = yield* makeSummaryOriginResolver;
  return {
    sql,
    append,
    lookup: (patch = {}) => Effect.promise(() => resolve({ ...input, ...patch })),
  };
});

it.effect("requires the exact visible multi-message reply and preserves the original route", () =>
  Effect.gen(function* () {
    const { lookup, sql } = yield* fixture;
    assert.deepEqual(
      yield* lookup({ modelSelection: { provider: "codex", model: "fake" } }),
      modelSelection,
    );
    for (const patch of [
      { threadId: "elsewhere" },
      { turnId: "other" },
      { sessionEpoch: 6 },
      { text: input.text.trim() },
      { text: "First." },
      { text: "Question" },
      { text: "First.hidden\ntext\n\nSecond. " },
    ])
      assert.isNull(yield* lookup(patch));
    yield* sql`UPDATE projection_thread_messages SET is_streaming = 1 WHERE message_id = 'z'`;
    assert.isNull(yield* lookup());
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("fails closed when evidence falls beyond the bounded live stream window", () =>
  Effect.gen(function* () {
    const { lookup, sql, append } = yield* fixture;
    yield* sql`WITH RECURSIVE versions(v) AS (
        VALUES(3) UNION ALL SELECT v + 1 FROM versions WHERE v < 8192
      ) INSERT INTO orchestration_events
        (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          actor_kind, payload_json, metadata_json)
        SELECT 'event-' || v, 'thread', ${threadId}, v, 'thread.activity-appended', ${createdAt},
          'provider', '{}', '{}' FROM versions`;
    assert.deepEqual(yield* lookup(), modelSelection);
    yield* append(8193, "thread.activity-appended", {});
    assert.isNull(yield* lookup());
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("requires both successful projection and unique matching native settlement", () =>
  Effect.gen(function* () {
    const { lookup, sql, append } = yield* fixture;
    yield* sql`UPDATE projection_turns SET terminal_outcome = 'failed'`;
    assert.isNull(yield* lookup());
    yield* sql`UPDATE projection_turns SET terminal_outcome = 'completed'`;
    yield* append(3, "thread.turn-settled", settlement);
    assert.isNull(yield* lookup());
    yield* sql`DELETE FROM orchestration_events WHERE event_type = 'thread.turn-settled'`;
    assert.isNull(yield* lookup());
    yield* append(4, "thread.turn-settled", { ...settlement, outcome: "interrupted" });
    assert.isNull(yield* lookup());
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect(
  "rejects ambiguous, mismatched, invalid or compacted requests without composer fallback",
  () =>
    Effect.gen(function* () {
      const { lookup, sql, append } = yield* fixture;
      yield* append(3, "thread.turn-start-requested", request);
      assert.isNull(yield* lookup());
      yield* sql`DELETE FROM orchestration_events WHERE stream_version = 3`;
      for (const patch of [
        { messageId: "different" },
        { createdAt: "2026-09-02T12:00:00.000Z" },
        { modelSelection: { ...modelSelection, model: "different" } },
        { modelSelection: { ...modelSelection, options: { variant: 42 } } },
        { modelSelection: undefined },
      ]) {
        yield* sql`UPDATE orchestration_events SET payload_json = ${JSON.stringify({ ...request, ...patch })} WHERE stream_version = 1`;
        assert.isNull(yield* lookup());
      }
      yield* sql`DELETE FROM orchestration_events WHERE stream_version = 1`;
      assert.isNull(yield* lookup());
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect(
  "accepts inherited chat models only with matching turn attribution and no sub-route",
  () =>
    Effect.gen(function* () {
      const { lookup, sql } = yield* fixture;
      const selection = { provider: "cliProxy", model: "original" };
      const usageAttribution = { ...selection, interactionMode: "default" };
      yield* sql`UPDATE projection_turns SET usage_provider = 'cliProxy'`;
      const inherited = { ...request, modelSelection: undefined, usageAttribution };
      yield* sql`UPDATE orchestration_events SET payload_json = ${JSON.stringify(inherited)} WHERE stream_version = 1`;
      assert.deepEqual(yield* lookup(), selection);
      for (const modelSelection of [selection, undefined]) {
        const conflict = {
          ...request,
          modelSelection,
          usageAttribution: { ...usageAttribution, model: "other" },
        };
        yield* sql`UPDATE orchestration_events SET payload_json = ${JSON.stringify(conflict)} WHERE stream_version = 1`;
        assert.isNull(yield* lookup());
      }
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
