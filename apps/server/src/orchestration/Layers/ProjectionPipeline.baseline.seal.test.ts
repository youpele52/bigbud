import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ThreadId } from "@bigbud/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { finalizeThreadCanonicalHistory } from "../../deletion/Layers/CanonicalThreadCleanup.ts";
import { ProjectionThreadRepositoryLive } from "../../persistence/Layers/ProjectionThreads.ts";
import { PROJECTION_REPLAY_VERSION } from "../../persistence/ProjectionBaselineRows.ts";
import { ProjectionBaselineRepository } from "../../persistence/Services/ProjectionBaselines.ts";
import { ProjectionThreadRepository } from "../../persistence/Services/ProjectionThreads.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import {
  applyEvent,
  captureLogs,
  createProject,
  createThread,
  requestBaseline,
  sealTestAt,
} from "./ProjectionPipeline.baseline.seal.test.helpers.ts";
import { makeProjectionPipelinePrefixedTestLayer } from "./ProjectionPipeline.test.helpers.ts";

const freshLayer = () =>
  Layer.fresh(
    ProjectionThreadRepositoryLive.pipe(
      Layer.provideMerge(makeProjectionPipelinePrefixedTestLayer("bigbud-baseline-seal-")),
    ),
  );
const scenario = <E>(name: string, body: Effect.Effect<void, E, never>) =>
  it.live(name, () => body);
const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(freshLayer())) as Effect.Effect<A, unknown, never>;

/** An update of the projection rules: the verified baseline now belongs to an older version. */
const pretendRulesChanged = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE projection_baselines SET replay_version = NULL`;
});

scenario(
  "seals the first baseline, then verifies the next one by replay",
  run(
    Effect.gen(function* () {
      yield* createProject("p1");
      assert.equal(yield* requestBaseline, "sealed");
      yield* createProject("p2");
      assert.equal(yield* requestBaseline, "replayed");
    }),
  ),
);

scenario(
  "starts afresh after a rule change instead of replaying into rows of the old rules",
  run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* createProject("p1");
      assert.equal(yield* requestBaseline, "sealed");
      // What an update leaves behind: a live value today's rules would not write.
      yield* createProject("p2");
      yield* sql`UPDATE projection_projects SET title = 'old rules' WHERE project_id = 'p2'`;
      yield* pretendRulesChanged;
      assert.equal(yield* requestBaseline, "sealed");

      const verified = Option.getOrThrow(
        yield* (yield* ProjectionBaselineRepository).latestVerified(),
      );
      assert.equal(verified.replayVersion, PROJECTION_REPLAY_VERSION);
      yield* createProject("p3");
      assert.equal(yield* requestBaseline, "replayed");
      const [project] = yield* sql<{ title: string }>`
        SELECT title FROM projection_projects WHERE project_id = 'p2'`;
      assert.equal(project?.title, "old rules");
    }),
  ),
);

scenario(
  "does not seal a candidate that does not restore, and keeps the old baseline",
  run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* createProject("p1");
      const old = yield* requestBaseline;
      assert.equal(old, "sealed");
      yield* pretendRulesChanged;
      yield* createProject("p2");
      // A stored candidate row changes after its hash was taken.
      yield* sql.unsafe(`CREATE TRIGGER corrupt_candidate AFTER UPDATE OF payload_hash
        ON projection_baselines BEGIN
          UPDATE projection_baseline_rows SET row_json = json_set(row_json, '$.title', 'x')
          WHERE baseline_id = NEW.baseline_id AND table_name = 'projection_projects';
        END`);
      assert.equal(yield* requestBaseline, null);
      const rows = yield* sql<{ sequence: number; status: string }>`
        SELECT sequence, verification_status AS status FROM projection_baselines`;
      assert.deepEqual(rows, [{ sequence: 1, status: "verified" }]);
      const events = yield* sql`SELECT 1 FROM orchestration_events`;
      assert.equal(events.length, 2);
    }),
  ),
);

scenario(
  "recaptures a leftover candidate of older rules at the same sequence",
  run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const baselines = yield* ProjectionBaselineRepository;
      yield* createProject("p1");
      const projectors = (yield* sql<{ projector: string }>`
        SELECT projector FROM projection_state`).map((row) => row.projector);
      const first = Option.getOrThrow(yield* baselines.createCandidate(projectors));
      const same = Option.getOrThrow(yield* baselines.createCandidate(projectors));
      assert.equal(same.baselineId, first.baselineId);
      yield* pretendRulesChanged;
      const fresh = Option.getOrThrow(yield* baselines.createCandidate(projectors));
      assert.notEqual(fresh.baselineId, first.baselineId);
      assert.equal(fresh.replayVersion, PROJECTION_REPLAY_VERSION);
      // A verified row at the frontier is returned as it is, whatever its version.
      yield* baselines.markVerified(fresh.baselineId, fresh.sequence, sealTestAt);
      yield* pretendRulesChanged;
      const verified = Option.getOrThrow(yield* baselines.createCandidate(projectors));
      assert.equal(verified.baselineId, fresh.baselineId);
    }),
  ),
);

scenario(
  "waits for the startup backfills before capturing",
  Effect.suspend(() => {
    const logs = captureLogs();
    return run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* createProject("p1");
        yield* createThread("t1", "p1");
        yield* sql`UPDATE projection_usage_backfill_state SET completed = 0`;
        assert.equal(yield* requestBaseline, null);
        assert.include(logs.lines.join("\n"), "usage contributions");
        yield* sql`UPDATE projection_usage_backfill_state SET completed = 1`;

        yield* applyEvent("thread.message-sent", "t1", {
          threadId: "t1",
          messageId: "m1",
          role: "user",
          text: "hello",
          turnId: null,
          streaming: false,
          createdAt: sealTestAt,
          updatedAt: sealTestAt,
        });
        // An older estimator wrote this row; the state row still says "completed".
        yield* sql`UPDATE projection_thread_messages SET observable_estimator_version = 'old'`;
        const projectors = (yield* sql<{ projector: string }>`
          SELECT projector FROM projection_state`).map((row) => row.projector);
        const baselines = yield* ProjectionBaselineRepository;
        assert.isTrue(Option.isNone(yield* baselines.createCandidate(projectors)));
        yield* (yield* OrchestrationProjectionPipeline).backfillUsageContributions;
        assert.isTrue(Option.isSome(yield* baselines.createCandidate(projectors)));
      }).pipe(Effect.provide(logs.layer)),
    );
  }),
);

scenario(
  "ignores terminal activity and a removed worktree folder, and keeps both on restore",
  Effect.suspend(() => {
    const root = mkdtempSync(join(tmpdir(), "bigbud-seal-worktree-"));
    const worktreePath = join(root, "worktree");
    mkdirSync(worktreePath);
    return run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* createProject("p1");
        assert.equal(yield* requestBaseline, "sealed");
        yield* createThread("t1", "p1", { worktreePath });
        yield* createThread("t2", "p1", { worktreePath });
        rmSync(worktreePath, { recursive: true });
        yield* sql`UPDATE projection_threads SET latest_terminal_activity_at = ${sealTestAt}`;
        assert.equal(yield* requestBaseline, "replayed");

        const readIdentity = sql<Record<string, unknown>>`SELECT thread_id, worktree_inode,
          worktree_device, worktree_canonical_path, latest_terminal_activity_at
          FROM projection_threads ORDER BY thread_id`;
        const before = yield* readIdentity;
        assert.isNotNull(before[0]!.worktree_inode);
        const later = "2026-08-04T00:00:00.000Z";
        yield* sql`UPDATE projection_threads SET latest_terminal_activity_at = ${later}
          WHERE thread_id = 't1'`;
        yield* sql`DELETE FROM projection_threads WHERE thread_id = 't2'`;
        const baselines = yield* ProjectionBaselineRepository;
        const verified = Option.getOrThrow(yield* baselines.latestVerified());
        yield* baselines.restorePayload(baselines.payloadSource(verified), verified.sequence, []);
        assert.deepEqual(yield* readIdentity, [
          // An existing row keeps its newer live value; a recreated row gets the stored ones.
          { ...before[0]!, latest_terminal_activity_at: later },
          before[1]!,
        ]);
      }).pipe(Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true })))),
    );
  }),
);

scenario(
  "accepts threads purged without an event, but not an ordinary missing thread",
  run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threads = yield* ProjectionThreadRepository;
      const remove = (id: string) =>
        threads.deleteById({ threadId: ThreadId.make(id), threadIds: [ThreadId.make(id)] });
      yield* createProject("p1");
      yield* createProject("p2");
      yield* createThread("soft-deleted", "p1");
      yield* createThread("child", "p1", {
        parentThread: { threadId: "soft-deleted", projectId: "p1", title: "Parent" },
      });
      yield* createThread("leftover", "p2");
      yield* createThread("ordinary", "p1");
      yield* sql`UPDATE projection_threads SET deleted_at = ${sealTestAt}
        WHERE thread_id = 'soft-deleted'`;
      assert.equal(yield* requestBaseline, "sealed");

      yield* remove("soft-deleted");
      yield* applyEvent("project.deleted", "p2", { projectId: "p2", deletedAt: sealTestAt });
      yield* remove("leftover");
      assert.equal(yield* requestBaseline, "replayed");

      yield* remove("ordinary");
      yield* createProject("p3");
      assert.equal(yield* requestBaseline, null);
    }),
  ),
);

scenario(
  "prunes a deleted thread once a freshly sealed baseline covers it",
  run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* createProject("p1");
      yield* createThread("t1", "p1");
      assert.equal(yield* requestBaseline, "sealed");
      yield* pretendRulesChanged;
      const deleted = yield* applyEvent("thread.deleted", "t1", {
        threadId: "t1",
        deletedAt: sealTestAt,
      });
      yield* finalizeThreadCanonicalHistory({
        projectionPipeline: yield* OrchestrationProjectionPipeline,
        sql,
        threadId: ThreadId.make("t1"),
        deletionSequence: deleted.sequence,
      });
      const latest = Option.getOrThrow(
        yield* (yield* ProjectionBaselineRepository).latestVerified(),
      );
      assert.equal(latest.verificationDetail, "sealed");
      assert.equal(latest.sequence, deleted.sequence);
      const left = yield* sql<{ id: string }>`SELECT stream_id AS id FROM orchestration_events`;
      assert.isFalse(left.some((event) => event.id === "t1"));
    }),
  ),
);
