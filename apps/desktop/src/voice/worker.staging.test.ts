import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { packFiles } from "./pack.manifest";
import { encodeVoiceFrame, maxVoiceFrameBytes } from "./protocol";
import { VoiceWorker } from "./worker";
import { createVoiceStage, recoverVoiceStages } from "./worker.staging";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  spawn.mockReset();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "voice-stage-"));
  roots.push(root);
  return root;
}
const scratch = `bigbud-tts-${"f".repeat(32)}`;
function residue(path: string) {
  const dir = join(path, scratch);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "voices.bin"), "model");
}

it("uses exclusive private directories and only clears the closed instance", async () => {
  const root = fixture();
  const first = createVoiceStage(root)!;
  const second = createVoiceStage(root)!;
  expect(first.path).not.toBe(second.path);
  if (process.platform !== "win32") expect(statSync(first.path).mode & 0o077).toBe(0);
  residue(first.path);
  writeFileSync(join(first.path, scratch, "model.onnx"), "variant");
  await first.close();
  expect(existsSync(first.path)).toBe(false);
  expect(existsSync(second.path)).toBe(true);
});

it("clears every file of every pack", async () => {
  const root = fixture();
  for (const files of Object.values(packFiles)) {
    const stage = createVoiceStage(root)!;
    residue(stage.path);
    for (const { name } of files) writeFileSync(join(stage.path, scratch, name), "model");
    await stage.close();
    expect(existsSync(stage.path)).toBe(false);
  }
});

it("reclaims only confirmed dead owners and children, preserving ambiguous owners", async () => {
  const root = fixture();
  const stage = (owner: number, child?: number) => {
    const stage = createVoiceStage(root)!;
    stage.record(child);
    residue(stage.path);
    const path = stage.path.replace(`.tts-worker-${process.pid}-`, `.tts-worker-${owner}-`);
    renameSync(stage.path, path);
    return path;
  };
  const dead = stage(101, 102);
  const keep = [stage(103, 102), stage(101, 103), stage(104, 102), stage(101, 104), stage(101)];
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    expect(signal).toBe(0);
    if (pid === 103) return true;
    throw Object.assign(new Error(), { code: pid === 104 ? "EPERM" : "ESRCH" });
  });
  await recoverVoiceStages(root);
  expect(existsSync(dead)).toBe(false);
  for (const path of keep) expect(existsSync(path)).toBe(true);
});

it("does not traverse linked staging directories or delete unknown files", async () => {
  const root = fixture();
  const outside = fixture();
  const target = join(outside, "voices.bin");
  writeFileSync(target, "keep");
  const stage = createVoiceStage(root)!;
  symlinkSync(outside, join(stage.path, scratch), "junction");
  await stage.close();
  expect(existsSync(target)).toBe(true);
  expect(createVoiceStage(join(stage.path, scratch))).toBeUndefined();
  const other = createVoiceStage(root)!;
  writeFileSync(join(other.path, "unrelated"), "keep");
  await other.close();
  expect(existsSync(join(other.path, "unrelated"))).toBe(true);
});

it.each([true, false])(
  "keeps system speech and external paths with staging available=%s",
  async (available) => {
    const root = fixture();
    const packRoot = join(root, "packs");
    if (!available) writeFileSync(packRoot, "blocked");
    const child = Object.assign(new EventEmitter(), {
      pid: 12345,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      exitCode: null,
      signalCode: null,
      kill: vi.fn(),
    });
    spawn.mockReturnValueOnce(child);
    const worker = new VoiceWorker("voice-helper", root, vi.fn(), vi.fn(), "tts", packRoot, {
      kokoro: root,
      kitten: root,
      "kitten-micro": root,
      "kitten-mini": root,
      "kokoro-full": root,
      pocket: root,
    });
    const pending = worker.send({ type: "voices" });
    const env = spawn.mock.calls[0]![2].env;
    // These names are the contract with Rust's pack.model.rs.
    expect(Object.keys(env).filter((key) => key.startsWith("BIGBUD_TTS_EXTERNAL_"))).toEqual([
      "BIGBUD_TTS_EXTERNAL_KOKORO",
      "BIGBUD_TTS_EXTERNAL_KITTEN",
      "BIGBUD_TTS_EXTERNAL_KITTEN_MICRO",
      "BIGBUD_TTS_EXTERNAL_KITTEN_MINI",
      "BIGBUD_TTS_EXTERNAL_KOKORO_FULL",
      "BIGBUD_TTS_EXTERNAL_POCKET",
    ]);
    expect(env.BIGBUD_TTS_EXTERNAL_KOKORO).toBe(root);
    expect(env.TMPDIR).toBe(process.env.TMPDIR);
    const path = env.BIGBUD_TTS_STAGE_ROOT;
    if (available) {
      expect(dirname(path)).toBe(packRoot);
      residue(path);
    } else expect(path).toBe("");
    child.stdout.write(
      encodeVoiceFrame({
        type: "ready",
        version: 1,
        maxBytes: maxVoiceFrameBytes,
        epoch: "tts",
        sequence: 0,
        capabilities: ["tts"],
      }),
    );
    await pending;
    const stop = worker.terminate();
    if (available) expect(existsSync(path)).toBe(true);
    child.emit("close");
    await stop;
    if (available) await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  },
);
