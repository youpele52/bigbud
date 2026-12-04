import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { TransferManager } from "./TransferManager.ts";
import { TransferManagerLive } from "./Layers/TransferManagerLive.ts";
import { createTransferJob, type NewTransferJob } from "./transferJournal.ts";

it.effect("restores uncertain publications from SQLite without replaying Direct SSH writes", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 191 });
    const sql = yield* SqlClient.SqlClient;
    const job: NewTransferJob = {
      transferId: "11".repeat(16),
      direction: "upload",
      kind: "agent",
      sourceTargetId: null,
      sourceRoot: "/tmp",
      sourcePaths: ["/tmp/file"],
      destinationTargetId: "target-1",
      destinationRoot: "/workspace",
      destinationRelative: ".",
      placement: "tree",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const direct = "22".repeat(16);
    const receipt = "33".repeat(16);
    const userPaused = "44".repeat(16);
    yield* createTransferJob(sql, job);
    yield* createTransferJob(sql, { ...job, transferId: direct, kind: "directSsh" });
    yield* createTransferJob(sql, { ...job, transferId: receipt, kind: "directSsh" });
    yield* createTransferJob(sql, { ...job, transferId: userPaused });
    yield* sql`UPDATE transfer_jobs SET state = 'finalizing'`;
    yield* sql`UPDATE transfer_jobs SET state = 'paused', reason = 'user' WHERE transfer_id = ${userPaused}`;
    yield* sql`UPDATE transfer_jobs SET published_json = ${JSON.stringify([{ sourcePath: "/tmp/file", destinationPath: "/workspace/file", renamed: false }])} WHERE transfer_id = ${receipt}`;
    const manager = yield* TransferManager;
    const [first, second] = yield* Effect.all([manager.list(), manager.list()], { concurrency: 2 });
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.map(({ state }) => state),
      ["outcomeUnknown", "failed", "done", "paused"],
    );
    assert.match(first[1]!.reason!, /Check the destination before retrying/);
    assert.equal(first[2]!.published[0]?.destinationPath, "/workspace/file");
    assert.equal(first[3]!.reason, "user");
  }).pipe(
    Effect.provide(TransferManagerLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory()))),
  ),
);
