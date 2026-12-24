import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const memory = NodeSqliteClient.layerMemory();

it.effect("213 adds a nullable provider mode selection column to projection_threads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 212 });
    expect(yield* runMigrations({ toMigrationInclusive: 213 })).toEqual([
      [213, "ProjectionThreadsProviderModeSelection"],
    ]);
    const columns = yield* sql<{
      name: string;
      notnull: number;
      dflt_value: string | null;
    }>`PRAGMA table_info(projection_threads)`;
    const column = columns.find((row) => row.name === "provider_mode_selection_json");
    expect(column).toMatchObject({ notnull: 0, dflt_value: null });
  }).pipe(Effect.provide(memory)),
);
