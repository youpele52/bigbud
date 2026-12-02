import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  clearDirectSshUploadCheckpoint,
  loadDirectSshUploadCheckpoint,
  saveDirectSshUploadCheckpoint,
} from "./transferJournal.directSshUpload.ts";

const TestLayer = NodeSqliteClient.layerMemory();

it.effect("persists and clears a Direct SSH upload checkpoint", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 190 });
    const sql = yield* SqlClient.SqlClient;
    const checkpoint = {
      entryIndex: 2,
      stagePath: ".bigbud-xfer-0123456789abcdef0123456789abcdef",
      uploadId: "abcdef0123456789abcdef0123456789",
      sourceSize: 1234,
      sourceSha256: "a".repeat(64),
      phase: "claiming" as const,
    };
    yield* saveDirectSshUploadCheckpoint(
      sql,
      "1".repeat(32),
      checkpoint,
      "2026-12-01T00:00:00.000Z",
    );
    assert.deepStrictEqual(
      yield* loadDirectSshUploadCheckpoint(sql, "1".repeat(32), checkpoint.entryIndex),
      checkpoint,
    );
    yield* clearDirectSshUploadCheckpoint(sql, "1".repeat(32), checkpoint.entryIndex);
    assert.strictEqual(
      yield* loadDirectSshUploadCheckpoint(sql, "1".repeat(32), checkpoint.entryIndex),
      undefined,
    );
  }).pipe(Effect.provide(TestLayer)),
);
