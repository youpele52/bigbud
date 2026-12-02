import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

const GiB = 1024 ** 3;
const evidencePath = process.env.BIGBUD_TEST_TRANSFER_EVIDENCE;

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function waitForDone(live: Awaited<ReturnType<typeof makeLiveTransfer>>) {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const snapshot = await live.snapshot();
    if (snapshot?.state === "done" || snapshot?.state === "doneWithWarnings") return snapshot;
    if (snapshot?.state === "failed") throw new Error(`Transfer failed: ${snapshot.reason}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Timed out waiting for live transfer completion.");
}

async function recordEvidence(entry: Record<string, unknown>) {
  if (evidencePath)
    await appendFile(evidencePath, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

async function countTreeEntries(root: string): Promise<number> {
  const pending = [root];
  let count = 0;
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      count += 1;
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
    }
  }
  return count;
}

describe.skipIf(targetSkipReason !== undefined)("R9 M3 live transfer scale qualification", () => {
  it(
    "uploads a sparse 1 GiB file, verifies SHA-256 and publication, and records performance",
    { timeout: 60 * 60_000 },
    async () => {
      const live = await makeLiveTransfer("upload");
      const source = join(live.local, "payload");
      const destination = join(live.root, "received", "payload");
      const file = await open(source, "w");
      try {
        await file.truncate(GiB);
        // Sparse data is bounded in memory while ensuring the digest covers non-zero regions.
        const marker = randomBytes(64 * 1024);
        for (const offset of [
          0,
          256 * 1024 ** 2,
          512 * 1024 ** 2,
          768 * 1024 ** 2,
          GiB - marker.length,
        ]) {
          await file.write(marker, 0, marker.length, offset);
        }
        await file.close();
        const expectedSha256 = await hashFile(source);
        const before = process.memoryUsage();
        const started = performance.now();
        await live.manager.start(live.spec, live.proxy);
        const snapshot = await waitForDone(live);
        const durationMs = Math.round(performance.now() - started);
        const actualSha256 = await hashFile(destination);
        const after = process.memoryUsage();
        expect(actualSha256).toBe(expectedSha256);
        expect(snapshot.published).toHaveLength(1);
        expect(snapshot.published[0]?.destinationPath).toBe(destination);
        const mibPerSecond = Math.round((GiB / 1024 ** 2 / (durationMs / 1000)) * 100) / 100;
        const scpMiBPerSecond = Number(process.env.BIGBUD_TEST_TRANSFER_SCP_MIB_S);
        await recordEvidence({
          kind: "m3-live-1gib-upload",
          profile: targetConfig!.profile,
          bytes: GiB,
          sha256: actualSha256,
          durationMs,
          mibPerSecond,
          scpMiBPerSecond:
            Number.isFinite(scpMiBPerSecond) && scpMiBPerSecond > 0 ? scpMiBPerSecond : null,
          scpThroughputRatio:
            Number.isFinite(scpMiBPerSecond) && scpMiBPerSecond > 0
              ? Math.round((mibPerSecond / scpMiBPerSecond) * 1000) / 1000
              : null,
          rssDeltaBytes: after.rss - before.rss,
          heapDeltaBytes: after.heapUsed - before.heapUsed,
          arrayBuffersDeltaBytes: after.arrayBuffers - before.arrayBuffers,
        });
      } finally {
        await file.close().catch(() => undefined);
        await live.close();
      }
    },
  );

  it("uploads and verifies a 100,000-entry tree", { timeout: 60 * 60_000 }, async () => {
    const live = await makeLiveTransfer("upload", "tree");
    const sourceRoot = join(live.local, "tree");
    const started = performance.now();
    const before = process.memoryUsage();
    try {
      for (let directory = 0; directory < 100; directory += 1) {
        const directoryPath = join(sourceRoot, `dir-${directory}`);
        await mkdir(directoryPath, { recursive: true });
        for (let file = 0; file < 999; file += 1) {
          await writeFile(join(directoryPath, `file-${file}.txt`), `entry ${directory}:${file}\n`);
        }
      }
      await live.manager.start(live.spec, live.proxy);
      const snapshot = await waitForDone(live);
      const durationMs = Math.round(performance.now() - started);
      expect(snapshot.filesTotal).toBe(99_900);
      expect(await countTreeEntries(join(live.root, "received", "tree"))).toBe(100_000);
      expect(snapshot.published).toHaveLength(1);
      expect(snapshot.published[0]?.destinationPath).toBe(join(live.root, "received", "tree"));
      const samplePath = join(live.root, "received", "tree", "dir-99", "file-998.txt");
      const sample = await readFile(samplePath);
      expect(sample.toString("utf8")).toBe("entry 99:998\n");
      expect(createHash("sha256").update(sample).digest("hex")).toBe(
        createHash("sha256").update("entry 99:998\n").digest("hex"),
      );
      const after = process.memoryUsage();
      await recordEvidence({
        kind: "m3-live-100k-tree-upload",
        profile: targetConfig!.profile,
        entries: snapshot.filesTotal,
        durationMs,
        rssDeltaBytes: after.rss - before.rss,
        heapDeltaBytes: after.heapUsed - before.heapUsed,
        arrayBuffersDeltaBytes: after.arrayBuffers - before.arrayBuffers,
      });
    } finally {
      await live.close();
    }
  });
});
