import { randomBytes } from "node:crypto";

// A deliberately separate, fixture-only stdio lane. There is no tool, URL,
// credential, command, path or variable-length message on this protocol.
const size = 19;
const version = 1;
const refused = () => new Error("Private fixture protocol refused");

export function privateFixtureTurn(input: number) {
  if (!Number.isInteger(input) || input < 0 || input > 254) throw refused();
  const nonce = randomBytes(16);
  const frame = (type: number, value: number) =>
    Buffer.concat([Buffer.of(version, type), nonce, Buffer.of(value)]);
  const ready = Buffer.alloc(size);
  ready.set([version, 1]);
  let phase: "ready" | "model" | "result" | "done" | "failed" = "ready";
  let partial = Buffer.alloc(0);
  let result: number | undefined;
  const feed = (chunk: Uint8Array) => {
    const prior = phase;
    phase = "failed";
    if (
      !chunk.byteLength ||
      partial.byteLength + chunk.byteLength > size ||
      prior === "done" ||
      prior === "failed"
    )
      throw refused();
    partial = Buffer.concat([partial, chunk]);
    if (partial.byteLength < size) {
      phase = prior;
      return;
    }
    const received = partial;
    partial = Buffer.alloc(0);
    if (prior === "ready" && received.equals(ready)) {
      phase = "model";
      return { data: frame(2, input), finish: false };
    }
    if (prior === "model" && received.equals(frame(3, input))) {
      // Synthetic model: exactly one successor, not a proxy to an external service.
      phase = "result";
      return { data: frame(4, input + 1), finish: true };
    }
    if (prior !== "result" || !received.equals(frame(5, input + 1))) throw refused();
    result = received.readUInt8(size - 1);
    phase = "done";
  };
  const complete = () => {
    const received = phase;
    phase = "failed";
    if (received !== "done" || partial.length || result === undefined) throw refused();
    return result;
  };
  return { feed, complete };
}
