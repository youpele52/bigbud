import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { encodeVoiceFrame, maxVoiceFrameBytes, VoiceFrames } from "./protocol";
import { TtsWorker } from "./ttsWorker";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
afterEach(() => {
  spawn.mockReset();
  vi.useRealTimers();
});
function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
  });
  const requests: Record<string, unknown>[] = [];
  const frames = new VoiceFrames();
  child.stdin.on("data", (data: Buffer) => frames.push(data, (message) => requests.push(message)));
  spawn.mockReturnValueOnce(child);
  const emit = (event: object) => child.stdout.write(encodeVoiceFrame(event));
  const ready = () =>
    emit({
      type: "ready",
      version: 1,
      maxBytes: maxVoiceFrameBytes,
      capabilities: ["tts"],
      epoch: "epoch",
      sequence: 0,
    });
  return { child, requests, emit, ready };
}
const textInput = {
  id: "turn-1",
  text: "café is ready",
  offset: 0,
  final: true,
  voice: null,
  language: "en-US",
  rate: 1,
  includeInlineCode: false,
  includeCode: true,
  includePaths: false,
  includeUrls: true,
};

it("exchanges voices and phrase requests over the sequenced worker codec", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const voices = worker.voices();
  child.ready();
  await Promise.resolve();
  expect(child.requests[0]).toMatchObject({ type: "hello", version: 1, root: tmpdir() });
  expect(child.requests[1]).toEqual({ type: "voices" });
  child.emit({
    type: "voices",
    voices: [{ id: "system.samantha", name: "Samantha", language: "en-US" }],
    epoch: "epoch",
    sequence: 1,
  });
  await expect(voices).resolves.toEqual([
    { id: "system.samantha", name: "Samantha", language: "en-US" },
  ]);

  const phrase = worker.phrase(textInput);
  await Promise.resolve();
  expect(child.requests.at(-1)).toMatchObject({ type: "speak", ...textInput });
  child.emit({ type: "spoken", id: "turn-1", offset: 14, epoch: "epoch", sequence: 2 });
  await expect(phrase).resolves.toEqual({ type: "spoken", offset: 14 });

  const waiting = worker.phrase({ ...textInput, id: "turn-2", offset: 14 });
  await Promise.resolve();
  child.emit({ type: "waiting", id: "turn-2", epoch: "epoch", sequence: 3 });
  await expect(waiting).resolves.toEqual({ type: "waiting", offset: 14 });

  const done = worker.phrase({ ...textInput, id: "turn-3", offset: 14 });
  await Promise.resolve();
  child.emit({ type: "done", id: "turn-3", offset: 14, epoch: "epoch", sequence: 4 });
  await expect(done).resolves.toEqual({ type: "done", offset: 14 });

  const stopping = worker.stop();
  expect(child.child.kill).toHaveBeenCalledTimes(1);
  expect(child.child.kill).toHaveBeenCalledWith("SIGKILL");
  child.child.emit("close");
  await stopping;
});

it("tears down an idle helper after sixty seconds", async () => {
  vi.useFakeTimers();
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const voices = worker.voices();
  child.ready();
  await Promise.resolve();
  child.emit({ type: "voices", voices: [], epoch: "epoch", sequence: 1 });
  await expect(voices).resolves.toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(child.child.kill).toHaveBeenCalledTimes(1);
  expect(child.child.kill).toHaveBeenCalledWith("SIGKILL");
  child.child.emit("close");
});

it("validates UTF-8 byte offsets and the cumulative input byte limit", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  await expect(worker.phrase({ ...textInput, offset: 4 })).rejects.toThrow("Invalid TTS phrase");
  await expect(worker.phrase({ ...textInput, text: "é", offset: 1 })).rejects.toThrow(
    "Invalid TTS phrase",
  );
  await expect(worker.phrase({ ...textInput, text: "é".repeat(32_769) })).rejects.toThrow(
    "Invalid TTS phrase",
  );
  expect(spawn).not.toHaveBeenCalled();
});

it("rejects out-of-range worker offsets", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const phrase = worker.phrase(textInput);
  child.ready();
  await Promise.resolve();
  child.emit({ type: "done", id: "turn-1", offset: 99, epoch: "epoch", sequence: 1 });
  await expect(phrase).rejects.toThrow("Invalid TTS offset");
  const stopping = worker.stop();
  child.child.emit("close");
  await stopping;
});

it("kills and waits for confirmed exit during pending launch and concurrent stops", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const phrase = worker.phrase(textInput);
  const firstStop = worker.stop();
  const secondStop = worker.stop();
  await expect(phrase).rejects.toThrow("TTS stopped");
  expect(child.child.kill).toHaveBeenCalledTimes(1);
  expect(child.child.kill).toHaveBeenCalledWith("SIGKILL");
  let exited = false;
  void firstStop.then(() => {
    exited = true;
  });
  await Promise.resolve();
  expect(exited).toBe(false);
  child.child.emit("close");
  await expect(firstStop).resolves.toBeUndefined();
  await expect(secondStop).resolves.toBeUndefined();
  expect(exited).toBe(true);
});

it("terminates malformed TTS streams and makes stop await confirmed exit", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const phrase = worker.phrase(textInput);
  child.ready();
  await Promise.resolve();
  child.child.stdout.write(Buffer.alloc(4));

  await expect(phrase).rejects.toThrow("Voice service stopped");
  expect(child.child.kill).toHaveBeenCalledOnce();
  const stopping = worker.stop();
  let stopped = false;
  void stopping.then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  child.child.emit("close");
  await expect(stopping).resolves.toBeUndefined();
  expect(stopped).toBe(true);
});

it("rejects cancellation when process exit is not confirmed", async () => {
  vi.useFakeTimers();
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const phrase = worker.phrase(textInput);
  child.ready();
  await Promise.resolve();
  const stopping = worker.stop();
  await expect(phrase).rejects.toThrow("TTS stopped");
  const stopped = expect(stopping).rejects.toThrow("Voice worker exit was not confirmed");
  child.emit({ type: "done", id: "turn-1", offset: 14, epoch: "epoch", sequence: 1 });
  await vi.advanceTimersByTimeAsync(1501);
  await stopped;
  await expect(worker.stop()).rejects.toThrow("Voice worker exit was not confirmed");
  await expect(worker.voices()).rejects.toThrow("TTS worker is closed");
  expect(spawn).toHaveBeenCalledTimes(1);
  child.child.emit("close");
  await expect(worker.stop()).resolves.toBeUndefined();
});

it.each([null, "neural:kokoro:0"])(
  "keeps a slow phrase alive past the inventory deadline (%s)",
  async (voice) => {
    vi.useFakeTimers();
    const worker = new TtsWorker("voice-helper", tmpdir(), "/test-only/private-packs");
    const child = processFixture();
    const pending = worker.phrase({ ...textInput, voice });
    child.ready();
    await vi.advanceTimersByTimeAsync(31000);
    expect(spawn.mock.calls[0]?.[2].env.BIGBUD_TTS_PACK_ROOT).toBe("/test-only/private-packs");
    expect(child.child.kill).not.toHaveBeenCalled();
    child.emit({
      type: "spoken",
      id: textInput.id,
      offset: Buffer.byteLength(textInput.text),
      epoch: "epoch",
      sequence: 1,
    });
    await expect(pending).resolves.toMatchObject({ type: "spoken" });
    worker.close();
    child.child.emit("close", 0);
  },
);

it("pins the helper's resolved voice rather than enumeration order", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const resolved = vi.fn();
  const list = worker.voices("en-US", resolved);
  child.ready();
  await Promise.resolve();
  expect(child.requests[1]).toEqual({ type: "voices", language: "en-US" });
  const voices = ["one", "two"].map((id) => ({ id, name: id, language: "en_US" }));
  child.emit({ type: "voices", voices, defaultVoiceId: "two", epoch: "epoch", sequence: 1 });
  await list;
  expect(resolved).toHaveBeenCalledWith("two");
  await expect(worker.phrase({ ...textInput, language: "fr" })).rejects.toThrow("No matching");
  const phrase = worker.phrase(textInput);
  await Promise.resolve();
  expect(child.requests[2]).toMatchObject({ voice: "two" });
  child.emit({ type: "spoken", id: textInput.id, offset: 14, epoch: "epoch", sequence: 2 });
  await phrase;
  worker.close();
  child.child.emit("exit", 0);
});

it.each([null, "foreign"])(
  "does not silently substitute a voice for %s",
  async (defaultVoiceId) => {
    const worker = new TtsWorker("voice-helper", tmpdir());
    const child = processFixture();
    const list = worker.voices("en-US");
    child.ready();
    await Promise.resolve();
    child.emit({
      type: "voices",
      voices: [
        { id: "foreign", name: "Foreign", language: "fr" },
        { id: "one", name: "One", language: "en-US" },
      ],
      defaultVoiceId,
      epoch: "epoch",
      sequence: 1,
    });
    await list;
    await expect(worker.phrase(textInput)).rejects.toThrow("No matching");
    expect(child.requests).toHaveLength(2);
    const phrase = worker.phrase({ ...textInput, voice: "neural:kitten:0" });
    await Promise.resolve();
    expect(child.requests[2]).toMatchObject({ voice: "neural:kitten:0" });
    child.emit({ type: "spoken", id: textInput.id, offset: 14, epoch: "epoch", sequence: 2 });
    await phrase;
    worker.close();
    child.child.emit("exit", 0);
  },
);

it("fails closed after a malformed rescan and recovers with an older helper", async () => {
  const worker = new TtsWorker("voice-helper", tmpdir());
  const child = processFixture();
  const list = worker.voices("en-US");
  child.ready();
  await Promise.resolve();
  const voices = [{ id: "local", name: "Local", language: "en-US" }];
  child.emit({ type: "voices", voices, defaultVoiceId: "gone", epoch: "epoch", sequence: 1 });
  await expect(list).rejects.toThrow("Invalid TTS default voice");
  await expect(worker.phrase(textInput)).rejects.toThrow("No matching");
  const retry = worker.voices("en-US");
  await Promise.resolve();
  child.emit({ type: "voices", voices, epoch: "epoch", sequence: 2 });
  await retry;
  const phrase = worker.phrase(textInput);
  await Promise.resolve();
  expect(child.requests[3]).toMatchObject({ voice: "local" });
  child.emit({ type: "spoken", id: textInput.id, offset: 14, epoch: "epoch", sequence: 3 });
  await phrase;
  worker.close();
  child.child.emit("exit", 0);
});

it.each([
  [true, true],
  [false, false],
  ["true", false],
] as const)("requires a positive runtime probe response: %s", async (available, expected) => {
  const child = processFixture();
  const pending = TtsWorker.probeRuntime("voice-helper", tmpdir(), tmpdir());
  child.ready();
  await Promise.resolve();
  expect(child.requests[1]).toEqual({ type: "runtime-probe" });
  child.emit({ type: "runtime-probe", available, epoch: "epoch", sequence: 1 });
  expect(await pending).toBe(expected);
  expect(child.child.kill).toHaveBeenCalled();
  child.child.emit("close", 0);
});
