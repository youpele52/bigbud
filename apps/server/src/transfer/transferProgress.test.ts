import { assert, it } from "@effect/vitest";

import { TransferProgressTracker } from "./transferProgress.ts";

it("throttles snapshots to 4 Hz and journal writes to 1 Hz", () => {
  const tracker = new TransferProgressTracker({
    transferId: "11".repeat(16),
    state: "running",
    bytesDone: 0,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    warnings: [],
    published: [],
  });
  const first = tracker.update({
    bytesDone: 100,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    now: 1000,
  });
  assert.strictEqual(first.publish, true);
  assert.strictEqual(first.journal, true);
  const frequent = tracker.update({
    bytesDone: 150,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 10,
    now: 1100,
  });
  assert.strictEqual(frequent.publish, false);
  assert.strictEqual(frequent.journal, false);
  const next = tracker.update({
    bytesDone: 200,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 20,
    now: 2000,
  });
  assert.strictEqual(next.publish, true);
  assert.strictEqual(next.journal, true);
  assert.strictEqual(next.snapshot.etaSeconds, 3);
});

it("does not regress newer progress when a retry reports an older checkpoint", () => {
  const tracker = new TransferProgressTracker({
    transferId: "22".repeat(16),
    state: "running",
    bytesDone: 0,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 2,
    savedByDelta: 0,
    warnings: [],
    published: [],
  });
  tracker.update({
    bytesDone: 800,
    bytesTotal: 1000,
    filesDone: 1,
    filesTotal: 2,
    savedByDelta: 0,
    now: 1_000,
  });
  const staleRetry = tracker.update({
    bytesDone: 200,
    bytesTotal: 1000,
    filesDone: 0,
    filesTotal: 2,
    savedByDelta: 0,
    now: 1_100,
  });

  assert.strictEqual(staleRetry.snapshot.bytesDone, 800);
  assert.strictEqual(staleRetry.snapshot.filesDone, 1);

  const changedManifest = tracker.update({
    bytesDone: 0,
    bytesTotal: 100,
    filesDone: 0,
    filesTotal: 1,
    savedByDelta: 0,
    now: 1_200,
  });
  assert.strictEqual(changedManifest.snapshot.bytesDone, 100);
  assert.strictEqual(changedManifest.snapshot.filesDone, 1);

  const emptyManifest = tracker.update({
    bytesDone: 0,
    bytesTotal: 0,
    filesDone: 0,
    filesTotal: 0,
    savedByDelta: 0,
    now: 1_300,
  });
  assert.strictEqual(emptyManifest.snapshot.bytesDone, 0);
  assert.strictEqual(emptyManifest.snapshot.filesDone, 0);
});
