import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { makeThreadAssignmentSlots } from "../../orchestration-tools/ThreadAssignmentSlots.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import reconcile from "./203_ThreadAssignmentDelivery.ts";

const through203 = { toMigrationInclusive: 203 };
const memory = NodeSqliteClient.layerMemory();
const createdAt = "2026-12-19T10:00:00.000Z";
const pickup = "2026-12-19T10:01:00.000Z";
const workerGrant = '[{"operation":"worker-inspect"}]';
const slot = (assignmentId: string) => ({
  assignmentId,
  workerId: `worker-${assignmentId}`,
  sourceId: "source",
  invocationId: assignmentId,
  createdAt,
  deliveredAt: null,
  grantsJson: workerGrant,
  homeId: "home",
  digest: "digest",
});

// Record the actual old column layout as applied, rather than running the revised
// 201 and accidentally testing only the fresh-install path.
const legacy = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 200 });
  yield* sql`CREATE TABLE thread_assignment_slots (
    assignment_id TEXT PRIMARY KEY NOT NULL,
    backend_id TEXT NOT NULL, parent_task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL, origin_json TEXT NOT NULL, clause_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
    parent_revision INTEGER NOT NULL, home_id TEXT NOT NULL, worker_id TEXT NOT NULL,
    grants_json TEXT NOT NULL, payload_digest TEXT NOT NULL, source_id TEXT NOT NULL, invocation_id TEXT NOT NULL,
    created_at TEXT NOT NULL, delivered_at TEXT,
    UNIQUE(backend_id,parent_task_id,origin_json,clause_id,ordinal)
  )`;
  yield* sql`CREATE TABLE thread_assignment_invocations (
    invocation_key TEXT PRIMARY KEY NOT NULL,
    assignment_id TEXT NOT NULL REFERENCES thread_assignment_slots(assignment_id) ON DELETE CASCADE
  )`;
  yield* sql`CREATE TABLE thread_assignment_cancellations (
    assignment_id TEXT PRIMARY KEY NOT NULL, backend_id TEXT NOT NULL, worker_id TEXT NOT NULL
  )`;
  yield* sql`CREATE TRIGGER thread_assignment_cancel_update AFTER UPDATE OF revision,status ON workspace_tasks
    WHEN OLD.status='active' AND (NEW.revision<>OLD.revision OR NEW.status<>'active') BEGIN
      INSERT OR IGNORE INTO thread_assignment_cancellations
        SELECT assignment_id,backend_id,worker_id FROM thread_assignment_slots
        WHERE parent_task_id=OLD.task_id AND parent_revision=OLD.revision;
    END`;
  yield* sql`INSERT INTO effect_sql_migrations(migration_id,name) VALUES (201,'ThreadAssignmentSlots')`;
});

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO workspace_tasks(task_id,backend_id,thread_id,revision,status,sequence)
    VALUES('task','backend','caller',1,'active',1)`;
  for (const id of ["uncertain", "pending", "ordinary"]) {
    yield* sql`INSERT INTO thread_assignment_slots (
      assignment_id,backend_id,parent_task_id,caller_id,origin_json,clause_id,ordinal,parent_revision,
      home_id,worker_id,grants_json,payload_digest,source_id,invocation_id,created_at,delivered_at)
      VALUES(${id},'backend','task','caller','[]',${id},0,1,'home',${slot(id).workerId},
        ${id === "ordinary" ? '[{"operation":"inspect"}]' : workerGrant},'digest','source',${id},${createdAt},
        ${id === "pending" ? null : pickup})`;
  }
  yield* sql`INSERT INTO thread_assignment_invocations VALUES('key','uncertain')`;
});

it.effect(
  "203 upgrades an applied old 201 without launching uncertain workers or losing delivery fences",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* legacy;
      yield* seed;
      expect((yield* runMigrations(through203)).map(([id]) => id)).toEqual([202, 203]);
      yield* reconcile;
      const slots = yield* makeThreadAssignmentSlots;
      expect(yield* slots.claimWorker(slot("uncertain"))).toBe("uncertain");
      expect(yield* slots.startWorker(slot("uncertain"))).toBe(false);
      expect(
        yield* sql`SELECT claimed_at,started_at,report_ready_at,delivered_at FROM thread_assignment_slots
      WHERE assignment_id='uncertain'`,
      ).toEqual([
        { claimed_at: pickup, started_at: pickup, report_ready_at: null, delivered_at: null },
      ]);
      expect(
        yield* sql`SELECT delivered_at FROM thread_assignment_slots WHERE assignment_id='ordinary'`,
      ).toEqual([{ delivered_at: pickup }]);
      expect(
        yield* sql`SELECT assignment_id FROM thread_assignment_invocations WHERE invocation_key='key'`,
      ).toEqual([{ assignment_id: "uncertain" }]);
      expect(yield* slots.pending("backend")).toMatchObject([{ assignmentId: "pending" }]);
      const pending = slot("pending");
      expect(yield* slots.claimWorker(pending)).toBe("claimed");
      expect(yield* slots.startWorker(pending)).toBe(true);
      yield* slots.reportReady(pending, "bounded result");
      yield* reconcile;
      expect(yield* slots.pendingReport(pending)).toBe("bounded result");
      yield* sql`UPDATE workspace_tasks SET status='revoked',revision=2`;
      expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
      expect(yield* sql`SELECT assignment_id FROM thread_assignment_cancellations`).toHaveLength(3);
    }).pipe(Effect.provide(memory)),
);

it.effect(
  "203 is harmless on fresh 201 and preserves a completed worker across reapplication",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      expect((yield* runMigrations(through203)).at(-1)?.[0]).toBe(203);
      yield* seed;
      yield* sql`UPDATE thread_assignment_slots SET claimed_at=${createdAt},started_at=${createdAt},report_ready_at=${pickup}
      WHERE assignment_id='uncertain'`;
      const before = yield* sql`SELECT * FROM thread_assignment_slots ORDER BY assignment_id`;
      yield* reconcile;
      yield* reconcile;
      expect(yield* sql`SELECT * FROM thread_assignment_slots ORDER BY assignment_id`).toEqual(
        before,
      );
      expect(yield* runMigrations(through203)).toEqual([]);
      expect(
        yield* sql`SELECT name FROM sqlite_master WHERE type='trigger' AND sql LIKE '%DELETE FROM workspace_worker_report_outbox%'`,
      ).toHaveLength(1);
    }).pipe(Effect.provide(memory)),
);
