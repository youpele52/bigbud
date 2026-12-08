import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { OpenCodeBatchClient } from "./externalUsage.opencode.batchClient";
import type { OpenCodeBatchInput } from "./externalUsage.opencode.worker.batch";

const input: OpenCodeBatchInput = {
  file: "fixture.db",
  range: "all",
  generatedAtMs: 10,
  tableIndex: 0,
  cursorRowid: null,
  cursorCreated: null,
};
function fixture() {
  const worker = Object.assign(new EventEmitter(), {
    postMessage: vi.fn(),
    terminate: vi.fn(async () => 0),
    ref: vi.fn(),
    unref: vi.fn(),
  });
  return worker;
}

describe("desktop OpenCode worker lifetime", () => {
  it("reuses one worker between pages and closes it on lease release", async () => {
    const w = fixture();
    const create = vi.fn(() => w as unknown as Worker);
    const client = new OpenCodeBatchClient(create);
    for (const id of [null, 50, 25]) {
      const next = client.read({ ...input, cursorRowid: id }, "same database", () => true);
      w.emit("message", { records: [], cursorRowid: id });
      expect(await next).toMatchObject({ cursorRowid: id });
    }
    expect(create).toHaveBeenCalledOnce();
    expect(w.terminate).not.toHaveBeenCalled();
    client.close();
    expect(w.terminate).toHaveBeenCalledOnce();
  });
  it("settles a cancelled batch and ignores an old worker's late reply", async () => {
    const first = fixture(),
      second = fixture();
    const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const client = new OpenCodeBatchClient(create);
    const cancelled = client.read(input, "old", () => true);
    client.close();
    expect(await cancelled).toBeNull();
    const next = client.read(input, "new", () => true);
    first.emit("message", { records: [{ id: "stale" }] });
    second.emit("message", { records: [] });
    expect(await next).toEqual({ records: [] });
    client.close();
  });
  it("fails closed on a dead worker and does not create one after opt-out", async () => {
    const worker = fixture();
    const create = vi.fn(() => worker as unknown as Worker);
    const client = new OpenCodeBatchClient(create);
    expect(await client.read(input, "old", () => false)).toBeNull();
    expect(create).not.toHaveBeenCalled();
    const read = client.read(input, "old", () => true);
    worker.emit("exit", 1);
    expect(await read).toBeNull();
  });
});
