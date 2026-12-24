import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

// Fill only required columns so the fixture tracks the real projection schema.
const insertThread = Effect.fn("insertThread")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
  }>`PRAGMA table_info(projection_threads)`;
  const required = columns.filter(
    (c) => c.name === "thread_id" || (c.notnull && c.dflt_value === null),
  );
  const values = required.map((c) =>
    c.name === "thread_id" ? threadId : /INT|REAL|NUM/iu.test(c.type) ? 0 : "fixture",
  );
  yield* sql.unsafe(
    `INSERT INTO projection_threads(${required.map((c) => c.name).join(",")}) VALUES(${required.map(() => "?").join(",")})`,
    values,
  );
});

it.effect("upgrades a populated 209 database without widening grants or inventing pins", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 209 });
    // Grants belong to the pairing fixture; this test covers only the enrollment columns.
    yield* sql`PRAGMA foreign_keys = OFF`;
    yield* sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id,purpose) VALUES
        ('legacy-metadata','project-a','metadata'),('legacy-review','project-b','review')`;
    yield* sql`INSERT INTO workspace_isolation_fences VALUES('thread-a','claudeAgent'),('thread-b','codex')`;
    yield* sql`INSERT INTO workspace_tasks(task_id,backend_id,thread_id,revision,status,sequence)
        VALUES('task-a','backend','thread-a',1,'active',1)`;
    yield* insertThread("thread-a");
    yield* insertThread("thread-b");

    expect(yield* runMigrations({ toMigrationInclusive: 211 })).toEqual([
      [210, "WorkspaceReferencePins"],
      [211, "PeerReviewProfiles"],
    ]);
    // Legacy review grants stay top-level error handling; no nested file is inferred.
    expect(
      yield* sql`SELECT grant_id,purpose,review_focus,review_file FROM peer_inspection_enrollments ORDER BY grant_id`,
    ).toEqual([
      {
        grant_id: "legacy-metadata",
        purpose: "metadata",
        review_focus: "error-handling",
        review_file: null,
      },
      {
        grant_id: "legacy-review",
        purpose: "review",
        review_focus: "error-handling",
        review_file: null,
      },
    ]);
    const immutable = yield* Effect.flip(
      sql`UPDATE peer_inspection_enrollments SET review_focus='correctness' WHERE grant_id='legacy-review'`,
    );
    const reason = (immutable as { cause?: { cause?: unknown } }).cause?.cause;
    expect(String(reason)).toMatch(/fresh grant/u);
    yield* Effect.flip(
      sql`UPDATE peer_inspection_enrollments SET review_file='src/a.ts' WHERE grant_id='legacy-review'`,
    );
    // A nested file is only valid for a review enrollment, never a metadata one.
    yield* Effect.flip(
      sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id,purpose,review_file)
          VALUES('bad','project-c','metadata','src/a.ts')`,
    );
    yield* Effect.flip(
      sql`INSERT INTO peer_inspection_enrollments(grant_id,project_id,purpose,review_focus)
          VALUES('bad','project-c','review','anything')`,
    );
    expect(yield* sql`SELECT * FROM workspace_reference_pins`).toEqual([]);
    expect(yield* sql`SELECT * FROM workspace_isolation_fences ORDER BY thread_id`).toEqual([
      { thread_id: "thread-a", provider: "claudeAgent" },
      { thread_id: "thread-b", provider: "codex" },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("retires durable reference hints on deselect, archive, delete and revocation", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 211 });
    for (const id of ["a", "b", "c", "d"]) yield* insertThread(`thread-${id}`);
    const pin = (id: string, thread: string) =>
      sql`INSERT INTO workspace_reference_pins VALUES(${id},'backend',${thread},'codex','{}',unixepoch(),unixepoch()+60)`;
    const remaining = () =>
      sql<{ id: string }>`SELECT id FROM workspace_reference_pins ORDER BY id`.pipe(
        Effect.map((rows) => rows.map((row) => row.id)),
      );
    for (const id of ["a", "b", "c", "d"]) yield* pin(`catalog:${id}`, `thread-${id}`);
    yield* sql`INSERT INTO workspace_isolation_fences VALUES('thread-a','codex')`;
    yield* sql`INSERT INTO workspace_tasks(task_id,backend_id,thread_id,revision,status,sequence)
      VALUES('task-d','backend','thread-d',1,'active',1)`;

    yield* sql`DELETE FROM workspace_isolation_fences WHERE thread_id='thread-a'`;
    expect(yield* remaining()).toEqual(["catalog:b", "catalog:c", "catalog:d"]);
    yield* sql`UPDATE projection_threads SET archived_at='2026-12-20T00:00:00.000Z' WHERE thread_id='thread-b'`;
    expect(yield* remaining()).toEqual(["catalog:c", "catalog:d"]);
    yield* sql`DELETE FROM projection_threads WHERE thread_id='thread-c'`;
    expect(yield* remaining()).toEqual(["catalog:d"]);
    // Completion is not revocation; only an explicit revoke retires the hint.
    yield* sql`UPDATE workspace_tasks SET status='completed' WHERE task_id='task-d'`;
    expect(yield* remaining()).toEqual(["catalog:d"]);
    yield* sql`UPDATE workspace_tasks SET status='revoked' WHERE task_id='task-d'`;
    expect(yield* remaining()).toEqual([]);
    yield* Effect.flip(
      sql`INSERT INTO workspace_reference_pins VALUES('big','backend','thread-d','codex',${"x".repeat(32769)},0,1)`,
    );
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
