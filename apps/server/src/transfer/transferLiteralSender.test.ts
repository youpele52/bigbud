import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  TRANSFER_DELTA_BATCH_MAX_BYTES,
  TRANSFER_LITERAL_MAX_BYTES,
  transferLiteralDeltas,
} from "./transferLiteralSender.ts";

async function* chunks(values: readonly Uint8Array[]) {
  yield* values;
}

describe("transfer literal framing", () => {
  it("splits bounded literals, batches frames, and hashes the complete file", async () => {
    const first = new Uint8Array(400 * 1024).fill(0x31);
    const second = new Uint8Array(500 * 1024).fill(0x7a);
    const expected = new Uint8Array(first.length + second.length);
    expected.set(first);
    expected.set(second, first.length);
    const frames = [];
    for await (const frame of transferLiteralDeltas({
      transferId: new Uint8Array(16).fill(0x44),
      index: 3,
      expectedBytes: expected.length,
      source: chunks([first, second]),
    })) {
      frames.push(frame);
    }
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.at(-1)?.type).toBe("transferDelta");
    const deltas = frames.map((frame) => {
      if (frame.type !== "transferDelta") throw new Error("unexpected frame");
      return frame.value;
    });
    expect(deltas.slice(0, -1).every((delta) => !delta.last && delta.fileSha256.length === 0)).toBe(
      true,
    );
    expect(deltas.at(-1)?.last).toBe(true);
    expect(Buffer.from(deltas.at(-1)?.fileSha256 ?? []).toString("hex")).toBe(
      createHash("sha256").update(expected).digest("hex"),
    );
    const literals = deltas.flatMap((delta) =>
      delta.ops.map((operation) => (operation.kind === "literal" ? operation.literal : undefined)),
    );
    expect(
      literals.every(
        (literal) => literal !== undefined && literal.length <= TRANSFER_LITERAL_MAX_BYTES,
      ),
    ).toBe(true);
    expect(
      deltas.every(
        (delta) =>
          delta.ops.reduce(
            (size, operation) =>
              size + (operation.kind === "literal" ? operation.literal.length : 0) + 16,
            0,
          ) <= TRANSFER_DELTA_BATCH_MAX_BYTES,
      ),
    ).toBe(true);
    expect(Buffer.concat(literals.map((literal) => Buffer.from(literal ?? [])))).toEqual(
      Buffer.from(expected),
    );
  });

  it("emits one empty-file final delta", async () => {
    const frames = [];
    for await (const frame of transferLiteralDeltas({
      transferId: new Uint8Array(16),
      index: 0,
      expectedBytes: 0,
      source: chunks([]),
    })) {
      frames.push(frame);
    }
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: "transferDelta", value: { last: true, ops: [] } });
  });
});
