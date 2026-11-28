import { createHash } from "node:crypto";
import { appendFile, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalWorkspaceWatchAgent } from "../../remote-agent/localWorkspaceWatchAgent.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

/**
 * Real-agent acceptance for E4b (chunked full reads and decoding): a freshly built
 * `bigbud-remote-agent` in ephemeral mode on a disposable temp workspace, driven through the
 * real server preview path. Opt in with BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN=<absolute path>;
 * BIGBUD_TEST_E4B_EVIDENCE=<file> records value-free timings and memory as JSON lines.
 */
const agentBinary = process.env.BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN;
const enabled = typeof agentBinary === "string" && isAbsolute(agentBinary);
const evidence = process.env.BIGBUD_TEST_E4B_EVIDENCE;
const target = "ssh:host=fixture&transport=agent";
const MiB = 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const megabytes = (value: number) => Math.round((value / MiB) * 10) / 10;

function bigText(size: number, fill = "The quick brown fox jumps over the lazy dog 0123456789.\n") {
  const line = Buffer.from(fill);
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

describe.skipIf(!enabled)("E4b full reads against a real remote agent", () => {
  let agent: LocalWorkspaceWatchAgent;
  let root: string;
  let runtime: ReturnType<typeof makeRemoteWorkspaceRuntime>;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-remote-full-read-")));
    agent = new LocalWorkspaceWatchAgent({ resolveBinary: () => agentBinary! });
    runtime = makeRemoteWorkspaceRuntime({ resolve: () => agent.getWorkspaceClient() });
  });

  afterAll(async () => {
    agent?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  const read = (relativePath: string) =>
    Effect.runPromise(
      runtime.files.readFilePreview({ executionTargetId: target, cwd: root, relativePath }),
    );

  // 120 MiB: under the 128 MiB text delivery limit, which a larger file meets below.
  it.each([50, 120])(
    "reads a %i MiB text file whole and verified",
    { timeout: 300_000 },
    async (size) => {
      const bytes = bigText(size * MiB);
      await writeFile(join(root, `big-${size}.log`), bytes);
      await writeFile(join(root, "small.txt"), "small\n");
      global.gc?.();
      const before = process.memoryUsage();
      const started = performance.now();
      const reading = read(`big-${size}.log`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const smallStarted = performance.now();
      await read("small.txt");
      const smallMs = performance.now() - smallStarted;
      const preview = await reading;
      const readMs = performance.now() - started;
      const after = process.memoryUsage();
      expect(preview.contents.length).toBe(bytes.length);
      expect(preview).toMatchObject({
        sizeBytes: bytes.length,
        truncated: false,
        sha256: sha(bytes),
        textFormat: { encoding: "utf-8", lineEnding: "lf" },
      });
      // E4c: a whole file under the agent's cap is editable through patch saves.
      expect(preview.edit).toEqual({ mode: "guarded", maxBytes: 1024 * MiB, patch: true });
      const entry = {
        kind: "e4b-full-read-agent",
        sizeMiB: size,
        readMs: Math.round(readMs),
        concurrentSmallReadMs: Math.round(smallMs),
        rssDeltaMiB: megabytes(after.rss - before.rss),
        heapUsedDeltaMiB: megabytes(after.heapUsed - before.heapUsed),
        arrayBuffersDeltaMiB: megabytes(after.arrayBuffers - before.arrayBuffers),
        jsonMs: (() => {
          const jsonStarted = performance.now();
          JSON.stringify(preview);
          return Math.round(performance.now() - jsonStarted);
        })(),
      };
      if (evidence) await appendFile(evidence, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
    },
  );

  it("opens a 200 MiB file (over the 128 MiB delivery limit) as its start, read only", async () => {
    await writeFile(join(root, "huge.log"), bigText(200 * MiB));
    const preview = await read("huge.log");
    expect(preview).toMatchObject({
      sizeBytes: 200 * MiB,
      truncated: true,
      edit: { mode: "readOnly", reason: "tooLarge", limitBytes: 128 * MiB },
    });
    expect(preview.contents.length).toBeLessThanOrEqual(MiB);
    // The early-stopped lease was released, so another full read still runs at once.
    await writeFile(join(root, "after.txt"), bigText(2 * MiB));
    await expect(read("after.txt")).resolves.toMatchObject({ truncated: false });
  });

  it(
    "restarts when the file is rewritten during the read and returns one version",
    { timeout: 300_000 },
    async () => {
      const first = bigText(60 * MiB, "first version of this line\n");
      const second = bigText(60 * MiB, "second version, same size!\n");
      await writeFile(join(root, "moving.log"), first);
      const reading = read("moving.log");
      await new Promise((resolve) => setTimeout(resolve, 150));
      // In place (same inode), so only the lease's version checks can notice.
      const handle = await open(join(root, "moving.log"), "r+");
      await handle.write(second, 0, second.length, 0);
      await handle.close();
      const preview = await reading;
      expect([sha(first), sha(second)]).toContain(preview.sha256);
      expect(preview.sha256).toBe(sha(Buffer.from(preview.contents)));
    },
  );

  it("decodes Shift_JIS and BOM-less UTF-16, and stops at a binary file", async () => {
    await writeFile(
      join(root, "jp.txt"),
      Buffer.from([0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x0d, 0x0a]),
    );
    const text = "hello, world: こんにちは\nsecond line\n";
    await writeFile(
      join(root, "utf16.txt"),
      Buffer.from(new Uint16Array(Array.from(text, (c) => c.charCodeAt(0))).buffer),
    );
    await writeFile(
      join(root, "image.dat"),
      Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), bigText(4 * MiB)]),
    );
    await expect(read("jp.txt")).resolves.toMatchObject({
      contents: "こんにちは\r\n",
      // E4c: a lossless legacy decode saves back in its own encoding.
      edit: { mode: "guarded", patch: true },
      textFormat: { encoding: "shift_jis", bom: false, lineEnding: "crlf" },
    });
    await expect(read("utf16.txt")).resolves.toMatchObject({
      contents: text,
      edit: { mode: "guarded", patch: true },
      textFormat: { encoding: "utf-16le", bom: false, lineEnding: "lf" },
    });
    await expect(read("image.dat")).resolves.toMatchObject({
      contents: "",
      truncated: true,
      edit: { mode: "readOnly", reason: "binary" },
    });
  });
});
