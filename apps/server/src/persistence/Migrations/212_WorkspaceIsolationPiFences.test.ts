import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const memory = NodeSqliteClient.layerMemory();

it.effect("212 widens fences to private Pi and keeps every row, trigger and restriction", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 211 });
    const triggers = sql<{
      name: string;
      sql: string;
    }>`SELECT name,sql FROM sqlite_master WHERE type='trigger' AND sql LIKE '%workspace_isolation_fences%' ORDER BY name`;
    const before = yield* triggers;
    expect(before.map((row) => row.name)).toEqual([
      "workspace_isolation_fence_capacity",
      "workspace_isolation_fence_purged",
      "workspace_pin_deselect",
    ]);
    yield* Effect.flip(sql`INSERT INTO workspace_isolation_fences VALUES('early','pi')`);
    yield* sql`INSERT INTO workspace_isolation_fences VALUES('kept','copilot'),('codex','codex')`;
    yield* sql`INSERT INTO workspace_reference_pins VALUES('pin','backend','kept','copilot','{}',0,1)`;
    expect(yield* runMigrations({ toMigrationInclusive: 212 })).toEqual([
      [212, "WorkspaceIsolationPiFences"],
    ]);
    expect(yield* triggers).toEqual(before);
    expect(
      yield* sql`SELECT thread_id,provider FROM workspace_isolation_fences ORDER BY thread_id`,
    ).toEqual([
      { thread_id: "codex", provider: "codex" },
      { thread_id: "kept", provider: "copilot" },
    ]);
    yield* sql`INSERT INTO workspace_isolation_fences VALUES('private-pi','pi')`;
    for (const invalid of [
      sql`INSERT INTO workspace_isolation_fences VALUES('other','other')`,
      sql`INSERT INTO workspace_isolation_fences VALUES(' padded','pi')`,
      sql`INSERT INTO workspace_isolation_fences VALUES('private-pi','codex')`,
    ])
      yield* Effect.flip(invalid);
    yield* sql`DELETE FROM workspace_isolation_fences WHERE thread_id='kept'`;
    expect(yield* sql`SELECT * FROM workspace_reference_pins`).toEqual([]);
    const columns = yield* sql<{ name: string }>`PRAGMA table_info(workspace_isolation_fences)`;
    expect(columns.map((row) => row.name)).toEqual(["thread_id", "provider"]);
  }).pipe(Effect.provide(memory)),
);
