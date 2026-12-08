import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import * as Layer from "effect/Layer";

import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { TransferManager } from "./TransferManager.ts";
import { TransferManagerLive } from "./Layers/TransferManagerLive.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

const TestLayer = TransferManagerLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory()));

it.effect("creates, transitions, lists and queues cleanup for a transfer", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 193 });
    const manager = yield* TransferManager;
    const created = yield* manager.create(
      makeResolvedTransferSpec({
        transferId: "22".repeat(16),
        direction: "upload",
        kind: "agent",
        sources: [{ kind: "local", paths: ["/tmp/file"] }],
        destination: {
          kind: "workspace",
          executionTargetId: "target-1",
          workspaceRoot: "/workspace",
          relativePaths: ["file"],
        },
        placement: "tree",
      }),
    );
    assert.strictEqual(created.state, "queued");
    const publication = yield* manager.publication(created.transferId);
    assert.deepEqual(publication?.execution.destinationTargetId, "target-1");
    assert.strictEqual(publication?.snapshot.transferId, created.transferId);
    assert.deepEqual(yield* manager.transition(created.transferId, { type: "lanesOpened" }), {
      state: "scanning",
    });
    const listed = (yield* manager.list())[0];
    assert.strictEqual(listed?.state, "scanning");
    assert.deepEqual(
      { direction: listed?.direction, executionTargetId: listed?.executionTargetId },
      { direction: "upload", executionTargetId: "target-1" },
    );
    const observed: number[] = [];
    const observedTargets: string[] = [];
    const unsubscribe = yield* manager.subscribe(created.transferId, (snapshot) => {
      observed.push(snapshot.bytesDone);
      if (snapshot.executionTargetId) observedTargets.push(snapshot.executionTargetId);
    });
    assert.deepEqual(observedTargets, ["target-1"]);
    const progress = yield* manager.updateProgress(created.transferId, {
      bytesDone: 10,
      bytesTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 2,
      activeFiles: [
        {
          index: 0,
          relativePath: "file.txt",
          bytesDone: 10,
          bytesTotal: 100,
          savedByDelta: 2,
          state: "transferring",
        },
      ],
      now: 1_000,
    });
    assert.strictEqual(progress.bytesDone, 10);
    assert.deepEqual(progress.activeFiles, [
      {
        index: 0,
        relativePath: "file.txt",
        bytesDone: 10,
        bytesTotal: 100,
        savedByDelta: 2,
        state: "transferring",
      },
    ]);
    assert.deepEqual(observed, [0, 10]);
    assert.deepEqual((yield* manager.list())[0]?.activeFiles, progress.activeFiles);
    yield* manager.updateProgress(created.transferId, {
      bytesDone: 20,
      bytesTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 4,
      now: 1_100,
    });
    assert.deepEqual(observed, [0, 10]);
    yield* manager.updateProgress(created.transferId, {
      bytesDone: 30,
      bytesTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 6,
      now: 1_250,
    });
    assert.deepEqual(observed, [0, 10, 30]);
    unsubscribe();
    const allObserved: number[] = [];
    const unsubscribeAll = yield* manager.subscribeAll((snapshot) =>
      allObserved.push(snapshot.bytesDone),
    );
    assert.deepEqual(allObserved, [30]);
    yield* manager.updateProgress(created.transferId, {
      bytesDone: 40,
      bytesTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 8,
      now: 1_500,
    });
    assert.deepEqual(allObserved, [30, 40]);
    unsubscribeAll();
    yield* manager.updateProgress(created.transferId, {
      bytesDone: 50,
      bytesTotal: 100,
      filesDone: 0,
      filesTotal: 1,
      savedByDelta: 10,
      now: 1_750,
    });
    assert.deepEqual(allObserved, [30, 40]);
    assert.strictEqual((yield* manager.list())[0]?.savedByDelta, 2);
    yield* manager.enqueueCleanup("target-1", created.transferId);
    assert.deepEqual(yield* manager.pendingCleanup("target-1"), [created.transferId]);
  }).pipe(Effect.provide(TestLayer)),
);

it.effect("publishes and reloads completion timestamps for successful transfers", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 193 });
    const manager = yield* TransferManager;
    for (const [transferId, hasWarnings, expectedState] of [
      ["33".repeat(16), false, "done"],
      ["44".repeat(16), true, "doneWithWarnings"],
    ] as const) {
      const created = yield* manager.create(
        makeResolvedTransferSpec({
          transferId,
          direction: "upload",
          kind: "agent",
          sources: [{ kind: "local", paths: ["/tmp/file"] }],
          destination: {
            kind: "workspace",
            executionTargetId: "target-1",
            workspaceRoot: "/workspace",
            relativePaths: ["file"],
          },
          placement: "tree",
        }),
      );
      const broadcasts: TransferSnapshot[] = [];
      const unsubscribe = yield* manager.subscribe(created.transferId, (snapshot) =>
        broadcasts.push(snapshot),
      );
      const warning = { code: "ENTRY_WARNINGS", message: "Some entries were skipped." };
      yield* manager.transition(created.transferId, { type: "lanesOpened" });
      yield* manager.transition(created.transferId, { type: "manifestComplete" });
      yield* manager.transition(created.transferId, {
        type: "entriesSettled",
        hasWarnings,
        ...(hasWarnings ? { warnings: [warning] } : {}),
      });
      if (hasWarnings) yield* manager.saveResults(created.transferId, [], [warning]);
      yield* manager.transition(created.transferId, { type: "commitAcknowledged", hasWarnings });

      const completed = broadcasts.at(-1)!;
      assert.strictEqual(completed.state, expectedState);
      assert.match(completed.completedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const listed = (yield* manager.list()).find((snapshot) => snapshot.transferId === transferId);
      assert.strictEqual(listed?.completedAt, completed.completedAt);
      assert.strictEqual(
        (yield* manager.publication(transferId))?.snapshot.completedAt,
        completed.completedAt,
      );

      // Result persistence can happen after completion; it must not replace the completion time.
      yield* manager.saveResults(transferId, completed.published, completed.warnings);
      assert.strictEqual(
        (yield* manager.list()).find((snapshot) => snapshot.transferId === transferId)?.completedAt,
        completed.completedAt,
      );
      unsubscribe();
    }
  }).pipe(Effect.provide(TestLayer)),
);

it.effect(
  "clears completed transfer history without touching active jobs and broadcasts hidden IDs",
  () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 193 });
      const manager = yield* TransferManager;
      const completedId = "55".repeat(16);
      const activeId = "66".repeat(16);
      const make = (transferId: string) =>
        makeResolvedTransferSpec({
          transferId,
          direction: "upload",
          kind: "agent",
          sources: [{ kind: "local", paths: ["/tmp/file"] }],
          destination: {
            kind: "workspace",
            executionTargetId: "target-1",
            workspaceRoot: "/workspace",
            relativePaths: ["file"],
          },
          placement: "tree",
        });
      yield* manager.create(make(completedId));
      yield* manager.create(make(activeId));
      yield* manager.transition(completedId, { type: "lanesOpened" });
      yield* manager.transition(completedId, { type: "manifestComplete" });
      yield* manager.transition(completedId, { type: "entriesSettled", hasWarnings: false });
      yield* manager.transition(completedId, { type: "commitAcknowledged", hasWarnings: false });
      const events: TransferSnapshot[] = [];
      const stop = yield* manager.subscribeAll((snapshot) => events.push(snapshot));

      assert.deepEqual(yield* manager.clearHistory(), [completedId]);
      assert.deepEqual(yield* manager.clearHistory(), []);
      assert.deepEqual(
        (yield* manager.list()).map(({ transferId }) => transferId),
        [activeId],
      );
      assert.strictEqual((yield* manager.publication(completedId))?.snapshot.state, "done");
      assert.strictEqual(
        events.find((snapshot) => snapshot.transferId === completedId && snapshot.historyHidden)
          ?.historyHidden,
        true,
      );
      assert.strictEqual((yield* manager.publication(activeId))?.snapshot.state, "queued");
      stop();
    }).pipe(Effect.provide(TestLayer)),
);
