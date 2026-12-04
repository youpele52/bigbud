import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, open, readFile, readdir, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";
import { makeLiveTransfer, targetConfig, targetSkipReason } from "./transfer.realAgent.fixture.ts";

const GiB = 1024 ** 3;
const localProcess = !targetConfig && process.env.BIGBUD_TEST_LOCAL_AGENT_SCALE === "1";
const evidencePath = process.env.BIGBUD_TEST_TRANSFER_EVIDENCE;

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function writeSparsePayload(path: string): Promise<void> {
  const file = await open(path, "w");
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
  } finally {
    await file.close().catch(() => undefined);
  }
}

async function waitForDone(live: Awaited<ReturnType<typeof makeLiveTransfer>>) {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const snapshot = await live.snapshot();
    if (snapshot?.state === "done") return snapshot;
    if (snapshot?.state === "doneWithWarnings" || snapshot?.state === "failed") {
      throw new Error(
        `Transfer did not finish cleanly (${snapshot.state}): ${snapshot.reason ?? ""}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Timed out waiting for live transfer completion.");
}

async function recordEvidence(entry: Record<string, unknown>) {
  if (evidencePath)
    await appendFile(evidencePath, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
}

async function hashTree(root: string): Promise<{ entries: number; files: number; sha256: string }> {
  const pending = [root];
  const entries: Array<{ path: string; kind: "directory" | "file" }> = [];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path =
        directory === root ? entry.name : `${directory.slice(root.length + 1)}/${entry.name}`;
      if (entry.isDirectory()) {
        entries.push({ path, kind: "directory" });
        pending.push(join(directory, entry.name));
      } else {
        entries.push({ path, kind: "file" });
      }
    }
  }
  entries.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : left.kind.localeCompare(right.kind),
  );
  const hash = createHash("sha256");
  for (const entry of entries) {
    hash.update(entry.kind).update("\0").update(entry.path).update("\0");
    if (entry.kind === "file") hash.update(await readFile(join(root, entry.path)));
  }
  return {
    entries: entries.length,
    files: entries.filter((entry) => entry.kind === "file").length,
    sha256: hash.digest("hex"),
  };
}

describe.skipIf(targetSkipReason !== undefined && !localProcess)(
  "R9 M3 same-host agent-process scale qualification",
  () => {
    it(
      "uploads a sparse 1 GiB file, verifies SHA-256 and publication, and records performance",
      { timeout: 60 * 60_000 },
      async () => {
        const live = await makeLiveTransfer("upload", "payload", localProcess);
        const source = join(live.local, "payload");
        const destination = join(live.root, "received", "payload");
        try {
          await writeSparsePayload(source);
          const expectedSha256 = await hashFile(source);
          const before = process.memoryUsage();
          const started = performance.now();
          await live.manager.start(live.spec, live.proxy);
          const snapshot = await waitForDone(live);
          const durationMs = Math.round(performance.now() - started);
          const actualSha256 = await hashFile(destination);
          const after = process.memoryUsage();
          expect(actualSha256).toBe(expectedSha256);
          expect(snapshot.state).toBe("done");
          expect(snapshot.bytesDone).toBe(GiB);
          expect(snapshot.filesDone).toBe(1);
          expect(snapshot.warnings).toEqual([]);
          expect(snapshot.published).toHaveLength(1);
          expect(snapshot.published[0]?.destinationPath).toBe(destination);
          await live.waitForExecution();
          const localAgentMiBPerSecond =
            Math.round((GiB / 1024 ** 2 / (durationMs / 1000)) * 100) / 100;
          await recordEvidence({
            kind: "m3-same-host-agent-process-1gib-upload",
            route: "server and agent process on the same host; no SSH or network qualification",
            profile: targetConfig?.profile ?? "local-process",
            platform: process.platform,
            arch: process.arch,
            bytes: GiB,
            sha256: actualSha256,
            durationMs,
            localAgentMiBPerSecond,
            serverProcessRssDeltaBytes: after.rss - before.rss,
            serverProcessHeapDeltaBytes: after.heapUsed - before.heapUsed,
            serverProcessArrayBuffersDeltaBytes: after.arrayBuffers - before.arrayBuffers,
          });
        } finally {
          await live.close();
        }
      },
    );

    it(
      "downloads a sparse 1 GiB file and records same-host performance",
      { timeout: 60 * 60_000 },
      async () => {
        const live = await makeLiveTransfer("download", "payload", localProcess);
        const source = join(live.root, "payload");
        const destination = join(live.local, "downloaded", "payload");
        try {
          await writeSparsePayload(source);
          const expectedSha256 = await hashFile(source);
          const before = process.memoryUsage();
          const started = performance.now();
          await live.manager.start(live.spec, live.proxy);
          const snapshot = await waitForDone(live);
          const durationMs = Math.round(performance.now() - started);
          const actualSha256 = await hashFile(destination);
          const after = process.memoryUsage();
          expect(actualSha256).toBe(expectedSha256);
          expect(snapshot.bytesDone).toBe(GiB);
          expect(snapshot.filesDone).toBe(1);
          expect(snapshot.warnings).toEqual([]);
          expect(snapshot.published).toHaveLength(1);
          expect(snapshot.published[0]?.destinationPath).toBe(destination);
          await live.waitForExecution();
          const localAgentMiBPerSecond =
            Math.round((GiB / 1024 ** 2 / (durationMs / 1000)) * 100) / 100;
          await recordEvidence({
            kind: "m3-same-host-agent-process-1gib-download",
            route: "server and agent process on the same host; no SSH or network qualification",
            profile: targetConfig?.profile ?? "local-process",
            platform: process.platform,
            arch: process.arch,
            bytes: GiB,
            sha256: actualSha256,
            durationMs,
            localAgentMiBPerSecond,
            serverProcessRssDeltaBytes: after.rss - before.rss,
            serverProcessHeapDeltaBytes: after.heapUsed - before.heapUsed,
            serverProcessArrayBuffersDeltaBytes: after.arrayBuffers - before.arrayBuffers,
          });
        } finally {
          await live.close();
        }
      },
    );

    it("uploads and verifies a 100,000-entry tree", { timeout: 60 * 60_000 }, async () => {
      const live = await makeLiveTransfer("upload", "tree", localProcess);
      const sourceRoot = join(live.local, "tree");
      try {
        for (let directory = 0; directory < 100; directory += 1) {
          const directoryPath = join(sourceRoot, `dir-${directory}`);
          await mkdir(directoryPath, { recursive: true });
          const filesInDirectory = directory === 0 ? 998 : 999;
          for (let file = 0; file < filesInDirectory; file += 1) {
            await writeFile(
              join(directoryPath, `file-${file}.txt`),
              `entry ${directory}:${file}\n`,
            );
          }
        }
        const expectedTree = await hashTree(sourceRoot);
        const before = process.memoryUsage();
        const started = performance.now();
        await live.manager.start(live.spec, live.proxy);
        const snapshot = await waitForDone(live);
        const durationMs = Math.round(performance.now() - started);
        const actualTree = await hashTree(join(live.root, "received", "tree"));
        // The relay manifest counts the selected root, every directory, and every file.
        expect(snapshot.filesTotal).toBe(100_000);
        expect(expectedTree.entries).toBe(99_999);
        expect(expectedTree.files).toBe(99_899);
        expect(expectedTree.entries + 1).toBe(snapshot.filesTotal);
        expect(actualTree).toEqual(expectedTree);
        expect(snapshot.published).toHaveLength(1);
        expect(snapshot.published[0]?.destinationPath).toBe(join(live.root, "received", "tree"));
        const after = process.memoryUsage();
        await live.waitForExecution();
        await recordEvidence({
          kind: "m3-same-host-agent-process-100k-tree-upload",
          route: "server and agent process on the same host; no SSH or network qualification",
          profile: targetConfig?.profile ?? "local-process",
          platform: process.platform,
          arch: process.arch,
          entries: snapshot.filesTotal,
          files: actualTree.files,
          sha256: actualTree.sha256,
          durationMs,
          serverProcessRssDeltaBytes: after.rss - before.rss,
          serverProcessHeapDeltaBytes: after.heapUsed - before.heapUsed,
          serverProcessArrayBuffersDeltaBytes: after.arrayBuffers - before.arrayBuffers,
        });
      } finally {
        await live.close();
      }
    });
  },
);
