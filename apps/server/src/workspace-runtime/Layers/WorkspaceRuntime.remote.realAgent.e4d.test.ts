import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { bytesToBase64, diffBytes } from "@bigbud/shared/filePatch";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalWorkspaceWatchAgent } from "../../remote-agent/localWorkspaceWatchAgent.ts";
import {
  bindPreviewParts,
  previewPartsUsage,
  takePreviewPart,
} from "../../workspace/WorkspaceFilePreview.parts.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

/**
 * Real-agent acceptance for E4d: a 250 MiB file opens whole through parts delivery (above the
 * old 128 MiB single-reply limit) and a one-line edit saves as a patch; a 300 MiB file is past
 * what the app can hold as one string (2^28 - 16 characters) and opens read only with its start;
 * "Reopen with encoding…"
 * decodes strictly; a path addressed by its listing escape is read by its bytes, read only.
 * Opt in with BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN=<absolute path>; BIGBUD_TEST_E4D_EVIDENCE=<file>
 * records value-free timings and memory as JSON lines.
 */
const agentBinary = process.env.BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN;
const enabled = typeof agentBinary === "string" && isAbsolute(agentBinary);
const evidence = process.env.BIGBUD_TEST_E4D_EVIDENCE;
const target = "ssh:host=fixture&transport=agent";
const MiB = 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const mib = (bytes: number) => Math.round(bytes / MiB);

function bigText(size: number) {
  const line = Buffer.from("The quick brown fox jumps over the lazy dog 0123456789.\n");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

describe.skipIf(!enabled)("E4d editor at scale against a real remote agent", () => {
  let agent: LocalWorkspaceWatchAgent;
  let root: string;
  let runtime: ReturnType<typeof makeRemoteWorkspaceRuntime>;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-remote-e4d-")));
    agent = new LocalWorkspaceWatchAgent({ resolveBinary: () => agentBinary!, restartDelayMs: 10 });
    runtime = makeRemoteWorkspaceRuntime({ resolve: () => agent.getWorkspaceClient() });
  });

  afterAll(async () => {
    agent?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  const read = (relativePath: string, extra: Record<string, unknown> = {}) =>
    Effect.runPromise(
      runtime.files.readFilePreview({
        executionTargetId: target,
        cwd: root,
        relativePath,
        delivery: "parts",
        ...extra,
      }),
    );

  it(
    "opens a 250 MiB file whole in parts and saves a one-line edit",
    { timeout: 600_000 },
    async () => {
      const base = bigText(250 * MiB);
      await writeFile(join(root, "huge.log"), base);
      const memoryBefore = process.memoryUsage();
      const started = performance.now();
      const preview = await read("huge.log");
      const readMs = performance.now() - started;
      expect(preview).toMatchObject({
        contents: "",
        truncated: false,
        sizeBytes: base.length,
        sha256: sha(base),
        edit: { mode: "guarded", maxBytes: 1024 * MiB, patch: true },
      });
      const parts = preview.textParts!;
      expect(parts.chars).toBe(base.length);
      bindPreviewParts(parts.handle, "test");
      const partsStarted = performance.now();
      const texts: string[] = [];
      for (let index = 0; index < parts.count; index += 1) {
        const answer = takePreviewPart(parts.handle, index, "test");
        if (answer.kind !== "text") throw new Error(`part ${index} is gone`);
        texts.push(answer.text);
      }
      const partsMs = performance.now() - partsStarted;
      const memoryPeak = process.memoryUsage();
      const text = texts.join("");
      texts.length = 0;
      expect(text.length).toBe(base.length);
      expect(sha(Buffer.from(text, "latin1"))).toBe(sha(base));

      // A one-line edit in the middle, as the app's patch worker would send it.
      const result = Buffer.concat([
        base.subarray(0, 125 * MiB),
        Buffer.from("EDITED LINE\n"),
        base.subarray(125 * MiB),
      ]);
      const patch = diffBytes(base, result);
      const saveStarted = performance.now();
      await expect(
        Effect.runPromise(
          runtime.files.writeFile({
            executionTargetId: target,
            cwd: root,
            relativePath: "huge.log",
            contents: "",
            operationId: `e4d-${Date.now()}`,
            expectedSha256: sha(base),
            patch: {
              baseSize: patch.baseSize,
              resultSha256: sha(result),
              resultSize: patch.resultSize,
              edits: patch.edits,
              inserted: bytesToBase64(patch.inserted),
            },
          }),
        ),
      ).resolves.toMatchObject({ resultSha256: sha(result) });
      const saveMs = performance.now() - saveStarted;
      expect(sha(await readFile(join(root, "huge.log")))).toBe(sha(result));
      expect(previewPartsUsage().held).toBeLessThanOrEqual(1);
      if (evidence)
        await appendFile(
          evidence,
          `${JSON.stringify({
            at: Date.now(),
            kind: "e4d-agent-250mib-open-and-one-line-save",
            readMs: Math.round(readMs),
            partsMs: Math.round(partsMs),
            parts: parts.count,
            saveMs: Math.round(saveMs),
            rssDeltaMiB: mib(memoryPeak.rss - memoryBefore.rss),
            heapDeltaMiB: mib(memoryPeak.heapUsed - memoryBefore.heapUsed),
            arrayBuffersDeltaMiB: mib(memoryPeak.arrayBuffers - memoryBefore.arrayBuffers),
          })}\n`,
        );
    },
  );

  it(
    "opens a 300 MiB file read only with its start, past the app's string limit",
    { timeout: 600_000 },
    async () => {
      const base = bigText(300 * MiB);
      await writeFile(join(root, "huger.log"), base);
      const preview = await read("huger.log");
      expect(preview).toMatchObject({
        truncated: true,
        sizeBytes: base.length,
        edit: { mode: "readOnly", reason: "tooLarge", limitBytes: 256 * MiB },
      });
      expect(preview.textParts).toBeUndefined();
      expect(preview.contents.length).toBe(1024 * 1024);
    },
  );

  it("reopens an unidentified file with the chosen encoding", async () => {
    // "Привет, мир" in Windows-1251: never guessed, so it opens unidentified.
    const bytes = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xec, 0xe8, 0xf0]);
    await writeFile(join(root, "ru.txt"), bytes);
    await expect(read("ru.txt")).resolves.toMatchObject({
      contents: "",
      edit: { mode: "readOnly", reason: "encodingUnknown" },
    });
    await expect(read("ru.txt", { encoding: "windows-1251" })).resolves.toMatchObject({
      contents: "Привет, мир",
      truncated: false,
      sha256: sha(bytes),
      edit: { mode: "readOnly", reason: "encodingNotSaveable" },
      textFormat: { encoding: "windows-1251", lossless: false },
    });
    await expect(read("ru.txt", { encoding: "utf-8" })).resolves.toMatchObject({
      edit: { mode: "readOnly", reason: "encodingInvalid" },
    });
  });

  it("reads a path addressed by its listing escape by its bytes, read only", async () => {
    await writeFile(join(root, "plain é.txt"), "by bytes\n");
    await expect(read("plain é.txt", { nameEscaped: true })).resolves.toMatchObject({
      relativePath: "plain é.txt",
      contents: "by bytes\n",
      edit: { mode: "readOnly", reason: "nameNotUtf8" },
    });
    // A backslash name stays unreachable (E4a).
    await expect(read("a\\\\b", { nameEscaped: true })).rejects.toBeDefined();
  });
});
