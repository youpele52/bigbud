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
