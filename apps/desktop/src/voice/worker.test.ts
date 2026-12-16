import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { encodeVoiceFrame, maxVoiceFrameBytes, VoiceFrames } from "./protocol";
import { VoiceWorker } from "./worker";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
afterEach(() => {
  spawn.mockReset();
  vi.useRealTimers();
});
function childProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  });
  const frames = new VoiceFrames();
  const requests: Record<string, unknown>[] = [];
  child.stdin.on("data", (chunk: Buffer) =>
    frames.push(chunk, (message) => requests.push(message)),
  );
  spawn.mockReturnValueOnce(child);
  const emit = (message: object) => child.stdout.write(encodeVoiceFrame(message));
  const ready = (
    epoch: string,
    capabilities = ["scan", "verify", "dictation", "cleanup", "hold-lease"],
  ) =>
    emit({
      type: "ready",
      version: 1,
      maxBytes: maxVoiceFrameBytes,
      capabilities,
      epoch,
      sequence: 0,
    });
  return { child, emit, ready, requests };
}
function fixture(mode: "audio" | "shortcuts" | "tts" = "audio") {
  const receive = vi.fn(),
    fail = vi.fn();
  const worker = new VoiceWorker("voice-helper", tmpdir(), receive, fail, mode);
  return { worker, receive, fail };
}

it.each([
  { epoch: "other", sequence: 1 },
  { epoch: "first", sequence: 2 },
  { epoch: "first", sequence: 0 },
])("ends a discontinuous stream and waits for explicit restart: %o", async (fault) => {
  const { worker, receive, fail } = fixture();
  const first = childProcess();
  const pending = worker.send({ type: "start", id: "one" });
  expect(first.requests.map((r) => r.type)).toEqual(["hello"]);
  first.ready("first");
  await pending;
  first.emit({ ...fault, type: "partial", id: "one", stable: "stale" });
  expect(fail).toHaveBeenCalledOnce();
  expect(spawn).toHaveBeenCalledOnce();
  const second = childProcess();
  const retry = worker.send({ type: "scan" });
  second.ready("second");
  await retry;
  first.emit({ type: "final", id: "one", epoch: "first", sequence: 1, text: "stale" });
  first.child.emit("close");
  second.emit({ type: "catalog", epoch: "second", sequence: 1 });
  expect(second.requests.map((r) => r.type)).toEqual(["hello", "scan"]);
  expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "catalog" }));
  worker.close();
  second.child.emit("close");
});

it("launches the TTS mode with its exact capability handshake", async () => {
  const { worker } = fixture("tts");
  const process = childProcess();
  const pending = worker.send({ type: "voices" });
  expect(spawn).toHaveBeenCalledWith(
    "voice-helper",
    ["--tts"],
    expect.objectContaining({ cwd: expect.any(String) }),
  );
  expect(process.requests[0]).toMatchObject({ type: "hello", version: 1 });
  process.ready("tts-epoch", ["tts"]);
  await pending;
  expect(process.requests.at(-1)).toEqual({ type: "voices" });
  worker.close();
  process.child.emit("close");
});

it("rejects TTS handshakes with extra or missing capabilities", async () => {
  const { worker } = fixture("tts");
  const process = childProcess();
  const pending = worker.send({ type: "voices" });
  process.ready("tts-epoch", ["tts", "dictation"]);
  await expect(pending).rejects.toThrow();
  expect(process.requests).toHaveLength(1);
  process.child.emit("close");
});

it.each(["valid", "legacy", "wrong-pins", "no-native"])(
  "negotiates the signed package scope before starting: %s",
  async (scenario) => {
    const golden = JSON.parse(
      readFileSync(
        new URL("../../../../protocol/voice/packages.fixture.json", import.meta.url),
        "utf8",
      ),
    ) as { packageDigests: string[]; capabilities: string[] };
    const native = scenario !== "legacy";
    const worker = new VoiceWorker("helper", tmpdir(), vi.fn(), vi.fn(), "audio", {
      digests: golden.packageDigests,
      runtime: native,
    });
    const child = childProcess();
    const pending = worker.send({ type: "scan" });
    expect(child.requests[0]).toMatchObject({ packageDigests: golden.packageDigests });
    const capabilities = [...golden.capabilities];
    if (scenario === "legacy") capabilities.pop();
    if (scenario === "valid" || scenario === "wrong-pins") capabilities.push("sherpa-onnx-2.0.4");
    child.emit({
      type: "ready",
      version: 1,
      maxBytes: maxVoiceFrameBytes,
      epoch: "pack",
      sequence: 0,
      capabilities,
      packageDigests:
        scenario === "wrong-pins" ? ["a".repeat(64), "b".repeat(64)] : golden.packageDigests,
    });
    if (scenario === "valid") {
      await pending;
      expect(child.requests.at(-1)).toEqual({ type: "scan" });
      worker.close();
    } else {
      await expect(pending).rejects.toThrow();
      expect(child.requests).toHaveLength(1);
    }
    child.child.emit("close");
  },
);

it("rejects incompatible handshakes before dispatch", async () => {
  const { worker, fail } = fixture();
  const first = childProcess();
  const pending = worker.send({ type: "start" });
  first.emit({
    type: "ready",
    version: 1,
    maxBytes: maxVoiceFrameBytes,
    capabilities: ["scan"],
    epoch: "old",
    sequence: 0,
  });
  await expect(pending).rejects.toThrow();
  expect(first.requests.map((r) => r.type)).toEqual(["hello"]);
  expect(fail).toHaveBeenCalledOnce();
  first.child.emit("close");
});

it("does not unload a warm model during a subsequent recording", async () => {
  vi.useFakeTimers();
  const { worker } = fixture();
  const process = childProcess();
  const start = worker.send({ type: "start", id: "one" });
  process.ready("epoch");
  await start;
  process.emit({ type: "final", id: "one", epoch: "epoch", sequence: 1, text: "done" });
  await worker.send({ type: "start", id: "two" });
  await vi.advanceTimersByTimeAsync(61000);
  expect(process.requests.map((r) => r.type)).toEqual(["hello", "start", "start"]);
  process.emit({ type: "cancelled", id: "two", epoch: "epoch", sequence: 2 });
  await vi.advanceTimersByTimeAsync(60000);
  expect(process.requests.at(-1)?.type).toBe("unload");
  worker.close();
  process.child.emit("close");
});

it("does not arm idle unload for a stale terminal after a new recording starts", async () => {
  vi.useFakeTimers();
  const { worker, receive } = fixture();
  const process = childProcess();
  const startFirst = worker.send({ type: "start", id: "one" });
  process.ready("epoch");
  await startFirst;
  await worker.send({ type: "start", id: "two" });

  process.emit({
    type: "error",
    id: "one",
    epoch: "epoch",
    sequence: 1,
    message: "previous recording failed late",
  });
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ type: "error", id: "one" }));
  await vi.advanceTimersByTimeAsync(60_001);
  expect(process.requests.map((request) => request.type)).toEqual(["hello", "start", "start"]);

  process.emit({ type: "final", id: "two", epoch: "epoch", sequence: 2, text: "done" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(process.requests.at(-1)?.type).toBe("unload");
  worker.close();
  process.child.emit("close");
});

it("does not let an idle unload from an old process close or message its replacement", async () => {
  vi.useFakeTimers();
  const { worker, receive } = fixture();
  const previous = childProcess();
  const startPrevious = worker.send({ type: "start", id: "one" });
  previous.ready("old");
  await startPrevious;
  previous.emit({ type: "final", id: "one", epoch: "old", sequence: 1, text: "done" });

  vi.advanceTimersByTime(60_000);
  worker.close();
  const replacement = childProcess();
  const startReplacement = worker.send({ type: "start", id: "two" });
  replacement.ready("new");
  await startReplacement;
  await Promise.resolve();
  await Promise.resolve();

  previous.emit({ type: "final", id: "one", epoch: "old", sequence: 2, text: "stale" });
  expect(replacement.requests.map((request) => request.type)).toEqual(["hello", "start"]);
  expect(receive).not.toHaveBeenCalledWith(expect.objectContaining({ text: "stale" }));
  await worker.send({ type: "scan" });
  expect(replacement.requests.at(-1)?.type).toBe("scan");

  worker.close();
  previous.child.emit("close");
  replacement.child.emit("close");
});
