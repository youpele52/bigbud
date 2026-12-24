import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { encodeVoiceFrame, maxVoiceFrameBytes } from "../../../apps/desktop/src/voice/protocol.ts";
import { assertTtsReady, checkVoiceResources } from "./voice.verify.ts";

const ready = {
  type: "ready",
  version: 1,
  capabilities: ["tts"],
  epoch: "worker",
  sequence: 0,
  maxBytes: maxVoiceFrameBytes,
};
it("requires exactly one complete TTS handshake, not a dictation worker", () => {
  const frame = encodeVoiceFrame(ready);
  assertTtsReady(frame);
  for (const output of [
    Buffer.alloc(0),
    frame.subarray(0, -1),
    Buffer.concat([frame, frame]),
    Buffer.concat([frame, Buffer.of(1)]),
  ])
    expect(() => assertTtsReady(output)).toThrow();
  for (const change of [
    { capabilities: ["scan"] },
    { capabilities: ["tts", "scan"] },
    { epoch: "" },
    { sequence: 1 },
    { version: 2 },
    { maxBytes: 1 },
    { type: "error" },
  ])
    expect(() => assertTtsReady(encodeVoiceFrame({ ...ready, ...change }))).toThrow(/readiness/);
});

function resources() {
  const root = mkdtempSync(join(tmpdir(), "voice-resources-"));
  return {
    root,
    [Symbol.dispose]() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it.each([
  "model.int8.onnx",
  "voices.bin",
  "runtime.tar.bz2",
  "libsherpa-onnx-c-api.dylib",
  "libonnxruntime.so.1.20",
  "ONNXRUNTIME.DLL",
])("rejects loose %s anywhere in resources", (name) => {
  using fixture = resources();
  const nested = join(fixture.root, "app.asar.unpacked", "nested");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, name), "");
  expect(() => checkVoiceResources(fixture.root)).toThrow(/On-demand/);
});

it("allows metadata but rejects embedded pack payloads in the ASAR file index", () => {
  using fixture = resources();
  const archive = join(fixture.root, "app.asar");
  function writeIndex(name: string) {
    const index = Buffer.from(
      JSON.stringify({ files: { voice: { files: { [name]: { size: 0 } } } } }),
    );
    const header = Buffer.alloc(16);
    header.writeUInt32LE(index.length, 12);
    writeFileSync(archive, Buffer.concat([header, index]));
  }
  writeIndex("pack.assets.json");
  checkVoiceResources(fixture.root);
  writeIndex("model.int8.onnx");
  expect(() => checkVoiceResources(fixture.root)).toThrow(/On-demand/);
  writeFileSync(archive, "bad");
  expect(() => checkVoiceResources(fixture.root)).toThrow(/Truncated/);
});
