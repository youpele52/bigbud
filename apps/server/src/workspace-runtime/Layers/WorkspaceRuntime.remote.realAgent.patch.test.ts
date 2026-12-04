import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { bytesToBase64, diffBytes } from "@bigbud/shared/filePatch";
import { encodeText } from "@bigbud/shared/textEncoding";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalWorkspaceWatchAgent } from "../../remote-agent/localWorkspaceWatchAgent.ts";
import type { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

/**
 * Real-agent acceptance for E4c (patch saves): a freshly built `bigbud-remote-agent` in
 * ephemeral mode on a disposable temp workspace, driven through the real server write path.
 * Opt in with BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN=<absolute path>; BIGBUD_TEST_E4C_EVIDENCE=<file>
 * records value-free timings as JSON lines.
 */
const agentBinary = process.env.BIGBUD_TEST_REMOTE_EDIT_AGENT_BIN;
const enabled = typeof agentBinary === "string" && isAbsolute(agentBinary);
const evidence = process.env.BIGBUD_TEST_E4C_EVIDENCE;
const target = "ssh:host=fixture&transport=agent";
const MiB = 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function bigText(size: number) {
  const line = Buffer.from("The quick brown fox jumps over the lazy dog 0123456789.\n");
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += line.length) line.copy(bytes, offset);
  return bytes;
}

describe.skipIf(!enabled)("E4c patch saves against a real remote agent", () => {
  let agent: LocalWorkspaceWatchAgent;
  let root: string;
  let runtime: ReturnType<typeof makeRemoteWorkspaceRuntime>;
  const steps: Array<{ step: number; uploadId: string; offset: number }> = [];
  let dropAfterParts: number | undefined;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "bigbud-remote-patch-")));
    agent = new LocalWorkspaceWatchAgent({ resolveBinary: () => agentBinary!, restartDelayMs: 10 });
    // Records every patch step, and can drop the connection right after a part is sent.
    const wrapped = new WeakSet<object>();
    const resolve = async (): Promise<RemoteAgentWorkspaceClient> => {
      const client = await agent.getWorkspaceClient();
      const connection = client.connection;
      if (wrapped.has(connection)) return client;
      wrapped.add(connection);
      const request = connection.request.bind(connection);
      connection.request = (frame, matches, signal) => {
        if (frame.type === "writePatchRequest") {
          const { step, uploadId, offset } = frame.value;
          steps.push({ step, uploadId, offset });
          const parts = steps.filter((entry) => entry.step === 2).length;
          if (step === 2 && dropAfterParts !== undefined && parts > dropAfterParts) {
            dropAfterParts = undefined;
            const pending = request(frame, matches, signal);
            // The agent process dies under the request, as on a dropped SSH connection.
            const pid = agent.processId;
            setTimeout(() => pid !== undefined && process.kill(pid, "SIGKILL"), 5);
            return pending;
          }
        }
        return request(frame, matches, signal);
      };
      return client;
    };
    runtime = makeRemoteWorkspaceRuntime({ resolve });
  });

  afterAll(async () => {
    agent?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  const read = (relativePath: string) =>
    Effect.runPromise(
      runtime.files.readFilePreview({ executionTargetId: target, cwd: root, relativePath }),
    );
  const save = (relativePath: string, base: Uint8Array, result: Uint8Array) => {
    const patch = diffBytes(base, result);
    return Effect.runPromise(
      runtime.files.writeFile({
        executionTargetId: target,
        cwd: root,
        relativePath,
        contents: "",
        operationId: `patch-${Math.random().toString(16).slice(2)}`,
        expectedSha256: sha(base),
        patch: {
          baseSize: patch.baseSize,
          resultSha256: sha(result),
          resultSize: patch.resultSize,
          edits: patch.edits,
          inserted: bytesToBase64(patch.inserted),
        },
      }),
    );
  };
  const staged = async () =>
    (await readdir(root)).filter((name) => name.startsWith(".bigbud-upload-"));

  it("saves a one-line edit of a 50 MiB file as a small patch", { timeout: 300_000 }, async () => {
    const base = bigText(50 * MiB);
    await writeFile(join(root, "big.log"), base);
    const preview = await read("big.log");
    expect(preview.edit).toEqual({ mode: "guarded", maxBytes: 1024 * MiB, patch: true });
    const result = Buffer.concat([
      base.subarray(0, 25 * MiB),
      Buffer.from("EDITED LINE\n"),
      base.subarray(25 * MiB),
    ]);
    steps.length = 0;
    const started = performance.now();
    await expect(save("big.log", base, result)).resolves.toEqual({
      relativePath: "big.log",
      resultSha256: sha(result),
    });
    const saveMs = performance.now() - started;
    expect(sha(await readFile(join(root, "big.log")))).toBe(sha(result));
    expect(
      steps.filter((entry) => entry.step === 2),
      JSON.stringify(steps),
    ).toHaveLength(1);
    expect(await staged()).toEqual([]);
    if (evidence)
      await appendFile(
        evidence,
        `${JSON.stringify({ at: Date.now(), kind: "e4c-agent-50mib-one-line", saveMs: Math.round(saveMs), composeSteps: steps.filter((entry) => entry.step === 3).length })}\n`,
      );
  });

  it("reports a conflict with the file's current hash", async () => {
    await writeFile(join(root, "c.txt"), "base\n");
    await writeFile(join(root, "c.txt"), "theirs\n");
    await expect(save("c.txt", Buffer.from("base\n"), Buffer.from("mine\n"))).rejects.toMatchObject(
      { conflict: true, currentSha256: sha(Buffer.from("theirs\n")) },
    );
    expect(await readFile(join(root, "c.txt"), "utf8")).toBe("theirs\n");
  });

  it("resumes after the connection drops mid-upload", { timeout: 300_000 }, async () => {
    const base = bigText(2 * MiB);
    await writeFile(join(root, "resume.txt"), base);
    const insert = bigText(6 * MiB);
    const result = Buffer.concat([base.subarray(0, MiB), insert, base.subarray(MiB)]);
    steps.length = 0;
    dropAfterParts = 2;
    await expect(save("resume.txt", base, result)).resolves.toMatchObject({
      resultSha256: sha(result),
    });
    expect(sha(await readFile(join(root, "resume.txt")))).toBe(sha(result));
    // A second begin named the upload (re-attach to the bytes the ended agent staged), and
    // the next part started past zero: resumed, not restarted.
    const resume = steps.findIndex((entry, index) => index > 0 && entry.step === 1);
    expect(resume).toBeGreaterThan(0);
    expect(steps[resume]!.uploadId).toBe(steps.find((entry) => entry.step === 2)!.uploadId);
    const nextPart = steps.slice(resume).find((entry) => entry.step === 2);
    expect(nextPart?.offset ?? 0).toBeGreaterThan(0);
    const parts = steps.filter((entry) => entry.step === 2).length;
    expect(parts).toBeLessThan(Math.ceil(insert.length / (MiB - 16 * 1024)) + 3);
    expect(await staged()).toEqual([]);
  });

  it("round-trips Shift_JIS and UTF-16 in their own encodings", async () => {
    const jp = Buffer.from([
      0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x0d, 0x0a,
    ]);
    await writeFile(join(root, "jp.txt"), jp);
    const jpPreview = await read("jp.txt");
    expect(jpPreview).toMatchObject({
      contents: "こんにちは\r\n",
      edit: { mode: "guarded", patch: true },
      textFormat: { encoding: "shift_jis", lossless: true },
    });
    const jpEncoded = encodeText("こんにちは、世界\r\n", jpPreview.textFormat!);
    if (jpEncoded.kind !== "bytes") throw new Error("not encodable");
    await save("jp.txt", jp, jpEncoded.bytes);
    expect(await read("jp.txt")).toMatchObject({
      contents: "こんにちは、世界\r\n",
      textFormat: { encoding: "shift_jis" },
    });
    const utf16 = Buffer.from([0xff, 0xfe, ...Buffer.from("hello\n", "utf16le")]);
    await writeFile(join(root, "u16.txt"), utf16);
    const u16 = await read("u16.txt");
    expect(u16).toMatchObject({
      contents: "hello\n",
      textFormat: { encoding: "utf-16le", bom: true },
    });
    const u16Encoded = encodeText("hello, wörld\n", u16.textFormat!);
    if (u16Encoded.kind !== "bytes") throw new Error("not encodable");
    await save("u16.txt", utf16, u16Encoded.bytes);
    const saved = await readFile(join(root, "u16.txt"));
    expect(Array.from(saved.subarray(0, 2))).toEqual([0xff, 0xfe]);
    expect(await read("u16.txt")).toMatchObject({ contents: "hello, wörld\n" });
  });

  it("a character Shift_JIS can't hold is saved as UTF-8 only on request", async () => {
    const jp = Buffer.from([0x82, 0xb1, 0x0a]);
    await writeFile(join(root, "emoji.txt"), jp);
    const preview = await read("emoji.txt");
    expect(encodeText("こ😀\n", preview.textFormat!)).toMatchObject({
      kind: "unrepresentable",
      character: "😀",
    });
    // "Save as UTF-8": the same patch path, writing UTF-8 bytes.
    await save("emoji.txt", jp, Buffer.from("こ😀\n"));
    expect(await read("emoji.txt")).toMatchObject({
      contents: "こ😀\n",
      textFormat: { encoding: "utf-8" },
    });
  });
});
