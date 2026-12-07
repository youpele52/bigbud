import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  getTransferPublicationRow,
  createTransferJob,
  updateTransferSnapshot,
} from "./transferJournal.ts";
import { updateFinderDelivery } from "./transferJournal.finderDrop.ts";

it.effect("persists a confirmed Finder path and rebases native drag grants to its parent", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 193 });
    const transferId = "a1".repeat(16);
    const stage = "/tmp/.bigbud-finder-stage";
    const sourcePath = `${stage}/remote.txt`;
    const destinationPath = "/Users/example/Remote.txt";
    yield* createTransferJob(sql, {
      transferId,
      direction: "download",
      kind: "agent",
      sourceTargetId: "ssh:fixture",
      sourceRoot: "/workspace",
      sourcePaths: ["remote.txt"],
      destinationTargetId: null,
      destinationRoot: stage,
      destinationRelative: ".",
      placement: "tree",
      createdAt: "2026-12-07T10:00:00.000Z",
      expiresAt: "2026-12-08T10:00:00.000Z",
    });
    const completedAt = "2026-12-07T10:01:00.000Z";
    yield* updateTransferSnapshot(
      sql,
      {
        transferId,
        state: "doneWithWarnings",
        bytesDone: 17,
        bytesTotal: 17,
        filesDone: 1,
        filesTotal: 1,
        savedByDelta: 0,
        warnings: [{ code: "fixture", message: "kept" }],
        published: [
          {
            sourcePath: "remote.txt",
            destinationPath: sourcePath,
            renamed: true,
            kind: "file",
            sizeBytes: 17,
          },
        ],
      },
      completedAt,
    );

    const result = yield* updateFinderDelivery(
      sql,
      {
        transferId,
        publishedPath: sourcePath,
        destinationPath,
      },
      "2026-12-07T10:02:00.000Z",
    );
    assert.strictEqual(result.completedAt, completedAt);
    assert.deepEqual(result.warnings, [{ code: "fixture", message: "kept" }]);
    assert.deepEqual(result.published, [
      {
        sourcePath: "remote.txt",
        destinationPath,
        renamed: true,
        kind: "file",
        sizeBytes: 17,
      },
    ]);

    const publication = yield* getTransferPublicationRow(sql, transferId);
    assert.strictEqual(publication?.execution.destinationRoot, "/Users/example");
    assert.strictEqual(publication?.execution.destinationRelative, ".");
    const retry = yield* updateFinderDelivery(
      sql,
      {
        transferId,
        publishedPath: sourcePath,
        destinationPath,
      },
      "2026-12-07T10:03:00.000Z",
    );
    assert.deepEqual(retry, result);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
