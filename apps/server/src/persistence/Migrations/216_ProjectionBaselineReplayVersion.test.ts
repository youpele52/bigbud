import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.effect("216 keeps existing baselines and marks their projection rules as unknown", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 215 });
    yield* sql`INSERT INTO projection_baselines
      (sequence, format_version, payload_json, payload_hash, verification_status, created_at)
      VALUES (7, 1, '{}', 'hash', 'verified', '2026-08-01T00:00:00.000Z')`;

    expect(yield* runMigrations({ toMigrationInclusive: 216 })).toEqual([
      [216, "ProjectionBaselineReplayVersion"],
    ]);
    expect(
      yield* sql`SELECT sequence, payload_hash, verification_status, replay_version
        FROM projection_baselines`,
    ).toEqual([
      { sequence: 7, payload_hash: "hash", verification_status: "verified", replay_version: null },
    ]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
