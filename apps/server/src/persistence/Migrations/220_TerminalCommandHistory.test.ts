import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import Migration0220 from "./220_TerminalCommandHistory.ts";

it.effect("keeps one row per scope and command and accepts only known sources", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0220;
    const insert = (scope: string, command: string, source: string) =>
      sql`INSERT INTO terminal_command_history
        (scope, command, cwd, source, use_count, first_used_at, last_used_at)
        VALUES (${scope}, ${command}, NULL, ${source}, 1, 't', 't')`;
    yield* insert("local", "ls", "screen");
    yield* insert("ssh:a", "ls", "shell-integration");
    assert.equal((yield* Effect.exit(insert("local", "ls", "screen")))._tag, "Failure");
    assert.equal((yield* Effect.exit(insert("local", "pwd", "other")))._tag, "Failure");
    const indexes = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'terminal_command_history'
      AND name LIKE 'idx_%' ORDER BY name`;
    assert.deepEqual(
      indexes.map((row) => row.name),
      ["idx_terminal_command_history_last_used", "idx_terminal_command_history_recent"],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
