import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";

import {
  insertCapturedBaseline,
  jsonBaselinePayloadSource,
  materializeBaselinePayloadJson,
} from "../../persistence/Layers/ProjectionBaselines.test.helpers.ts";
import {
  digestBaselinePayload,
  hashBaselinePayload,
  storedBaselinePayloadSource,
} from "../../persistence/ProjectionBaselineRows.ts";
import {
  PROJECTION_BASELINE_MISMATCH_BACKOFF_MS,
  makeBaselineMismatchBackoff,
} from "./ProjectionPipeline.baseline.mismatchBackoff.ts";
import { describeBaselineMismatch } from "./ProjectionPipeline.baseline.mismatch.ts";
import {
  captureLogs,
  createProject,
  createThread,
  requestBaseline,
  sealTestAt,
} from "./ProjectionPipeline.baseline.seal.test.helpers.ts";
import { makeProjectionPipelinePrefixedTestLayer } from "./ProjectionPipeline.test.helpers.ts";

const testLayer = () => Layer.fresh(makeProjectionPipelinePrefixedTestLayer("bigbud-mismatch-"));

it.live("counts missing, extra and changed rows, including a rare column", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* createProject("p1");
    for (let index = 0; index < 250; index += 1) yield* createThread(`t${index}`, "p1");
    yield* sql`INSERT INTO projection_turns (thread_id, turn_id, state, requested_at,
      checkpoint_files_json) VALUES ('t1', 'turn-1', 'running', ${sealTestAt}, '[]')`;
    const { baselineId, payloadHash } = yield* insertCapturedBaseline({
      sequence: 251,
      status: "candidate",
      createdAt: sealTestAt,
    });
    // Held outside the database: the report copies candidate rows into the workspace it is given.
    const candidateRows = jsonBaselinePayloadSource(
      yield* materializeBaselinePayloadJson(
        storedBaselinePayloadSource(sql, baselineId, payloadHash),
      ),
      payloadHash,
    );
    const { digest, tableDigests } = yield* digestBaselinePayload(candidateRows);
    assert.equal(digest, payloadHash);
    assert.equal(yield* hashBaselinePayload(candidateRows), payloadHash);
    assert.isTrue(tableDigests.has("projection_turns"));

    yield* sql`UPDATE projection_threads SET latest_turn_id = 'other'`;
    yield* sql`UPDATE projection_threads SET branch = 'rare' WHERE thread_id = 't249'`;
    yield* sql`UPDATE projection_turns SET state = 'completed'`;
    yield* sql`DELETE FROM projection_threads WHERE thread_id = 't5'`;
    yield* createProject("extra");
    const report = yield* describeBaselineMismatch({
      candidateId: baselineId,
      candidateRows,
      workspaceSql: sql,
    });
    assert.deepEqual(report, [
      {
        table: "projection_projects",
        onlyInCandidate: 0,
        onlyInReplay: 1,
        changedRows: 0,
        columns: {},
      },
      {
        table: "projection_threads",
        onlyInCandidate: 1,
        onlyInReplay: 0,
        changedRows: 249,
        columns: { branch: 1, latest_turn_id: 249 },
      },
      {
        table: "projection_turns",
        onlyInCandidate: 0,
        onlyInReplay: 0,
        changedRows: 1,
        columns: { state: 1 },
      },
    ]);
  }).pipe(Effect.provide(testLayer())),
);

it.live("logs one warning without cell values, then stops capturing candidates", () => {
  const logs = captureLogs();
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* createProject("p1");
    assert.equal(yield* requestBaseline, "sealed");
    yield* createProject("p2");
    yield* sql`UPDATE projection_projects SET title = 'private words' WHERE project_id = 'p2'`;
    assert.equal(yield* requestBaseline, null);
    const reports = logs.lines.filter((line) => line.includes("replay mismatch"));
    assert.equal(reports.length, 1);
    assert.include(reports[0]!, '"columns":{"title":1}');
    assert.notInclude(logs.lines.join("\n"), "private words");
    assert.notInclude(logs.lines.join("\n"), "Title of");

    const [before] = yield* sql<{ seq: number }>`SELECT seq FROM sqlite_sequence
      WHERE name = 'projection_baselines'`;
    yield* createProject("p3");
    assert.equal(yield* requestBaseline, null);
    const [after] = yield* sql<{ seq: number }>`SELECT seq FROM sqlite_sequence
      WHERE name = 'projection_baselines'`;
    assert.deepEqual(after, before);
  }).pipe(Effect.provide(testLayer().pipe(Layer.provideMerge(logs.layer))));
});

it.effect("waits longer after each mismatch, and not at all for another source baseline", () =>
  Effect.gen(function* () {
    const backoff = makeBaselineMismatchBackoff();
    yield* backoff.assertReady(1);
    const waits = [...PROJECTION_BASELINE_MISMATCH_BACKOFF_MS, 24 * 60 * 60 * 1000];
    for (const wait of waits) {
      yield* backoff.recordMismatch(1);
      yield* TestClock.adjust(wait - 1);
      const blocked = yield* Effect.exit(backoff.assertReady(1));
      assert.equal(blocked._tag, "Failure");
      yield* TestClock.adjust(1);
      yield* backoff.assertReady(1);
    }
    yield* backoff.recordMismatch(1);
    yield* backoff.assertReady(2);
    // The wait is gone for good, and the next mismatch starts from the shortest one.
    yield* backoff.recordMismatch(2);
    yield* TestClock.adjust(PROJECTION_BASELINE_MISMATCH_BACKOFF_MS[0]);
    yield* backoff.assertReady(2);
  }).pipe(Effect.provide(TestClock.layer())),
);
