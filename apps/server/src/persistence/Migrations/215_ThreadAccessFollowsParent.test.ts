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

it.effect("215 upgrades existing threads to follow their parent and queues one reconcile", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 214 });
    yield* insertThread("parent");
    yield* insertThread("child");
    yield* sql`UPDATE projection_threads SET parent_thread_id = 'parent', parent_thread_title = 'Parent' WHERE thread_id = 'child'`;

    expect(yield* runMigrations({ toMigrationInclusive: 215 })).toEqual([
      [215, "ThreadAccessFollowsParent"],
    ]);
    const columns = yield* sql<{
      name: string;
      notnull: number;
      dflt_value: string | null;
    }>`PRAGMA table_info(projection_threads)`;
    expect(columns.find((row) => row.name === "access_follows_parent")).toMatchObject({
      notnull: 1,
      dflt_value: "1",
    });
    expect(
      yield* sql`SELECT thread_id, access_follows_parent FROM projection_threads ORDER BY thread_id`,
    ).toEqual([
      { thread_id: "child", access_follows_parent: 1 },
      { thread_id: "parent", access_follows_parent: 1 },
    ]);
    expect(
      yield* sql`SELECT id, after_thread_id, completed FROM thread_access_follow_reconcile`,
    ).toEqual([{ id: 1, after_thread_id: "", completed: 0 }]);
    const indexes = yield* sql<{
      name: string;
    }>`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'projection_threads'`;
    expect(indexes.map((row) => row.name)).toContain("idx_projection_threads_parent_thread_id");
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
