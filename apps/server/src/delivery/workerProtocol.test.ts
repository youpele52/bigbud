import { describe, expect, it } from "vitest";
import {
  WORKER_MAX_FRAME_BYTES,
  WORKER_PROTOCOL_MAJOR,
  WORKER_PROTOCOL_MINOR,
  WorkerId,
  WorkerMessageKind,
  decodeWorkerFrame,
  encodeWorkerFrame,
} from "./workerProtocol.ts";

const hello = {
  protocolMajor: WORKER_PROTOCOL_MAJOR,
  protocolMinor: WORKER_PROTOCOL_MINOR,
  worker: WorkerId.Maintenance,
  kind: WorkerMessageKind.Hello,
  generation: 7,
  requestId: "hello-7",
  jsonPayload: new Uint8Array(),
  capabilities: [{ name: "maintenance.v1", major: 1, minor: 0 }],
  maxMessageBytes: WORKER_MAX_FRAME_BYTES,
};

describe("native worker envelope codec", () => {
  it("round-trips the shared hello envelope and big-endian size prefix", () => {
    const encoded = encodeWorkerFrame(hello);
    expect(encoded.readUInt32BE(0)).toBe(encoded.length - 4);
    expect(decodeWorkerFrame(encoded)).toEqual(hello);
  });

  it("rejects truncated, oversized, incompatible, and duplicate-field frames", () => {
    const frame = encodeWorkerFrame(hello);
    expect(() => decodeWorkerFrame(frame.subarray(0, frame.length - 1))).toThrow();
    const oversized = Buffer.alloc(4);
    oversized.writeUInt32BE(WORKER_MAX_FRAME_BYTES + 1);
    expect(() => decodeWorkerFrame(oversized)).toThrow();
    expect(() => encodeWorkerFrame({ ...hello, protocolMajor: 2 })).toThrow();
    const duplicate = Buffer.from([0, 0, 0, 4, 8, 1, 8, 1]);
    expect(() => decodeWorkerFrame(duplicate)).toThrow();
  });
});
