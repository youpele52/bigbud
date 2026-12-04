import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { FullReadBudget, WorkspaceFullReadBusyError } from "./WorkspaceFileFullRead.budget.ts";
import {
  readFullFile,
  WorkspaceFullReadTimedOutError,
  type FullReadPort,
} from "./WorkspaceFileFullRead.ts";
import { readFullPreview } from "./WorkspaceFilePreview.fullRead.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (length: number) => Uint8Array.from({ length }, (_, index) => 0x61 + (index % 26));
const limits = (overrides: Partial<ConstructorParameters<typeof FullReadBudget>[0]> = {}) =>
  new FullReadBudget({ largeBytes: 10, maxLarge: 2, maxBytes: 100, waitMs: 1_000, ...overrides });

/** A 2-byte-part port over `bytes` that counts lease releases. */
function port(bytes: Uint8Array, hooks: { beforePart?: (offset: number) => void } = {}) {
  const released: number[] = [];
  const value: FullReadPort = {
    partBytes: 2,
    readPart: async ({ offset }) => {
      hooks.beforePart?.(offset);
      const part = bytes.slice(offset, offset + 2);
      const last = offset + part.byteLength >= bytes.byteLength;
      return {
        bytes: part,
        sizeBytes: bytes.byteLength,
        version: "v",
        ...(last ? { sha256: sha(bytes) } : {}),
      };
    },
    release: ({ attempt }) => released.push(attempt),
  };
  return { port: value, released };
}

describe("E4b full-read memory budget", () => {
  it("runs at most two large reads at once and admits waiters in arrival order", async () => {
    const budget = limits();
    const first = await budget.acquire(20);
    const second = await budget.acquire(20);
    const order: string[] = [];
    const third = budget.acquire(20).then((release) => (order.push("third"), release));
    const small = budget.acquire(5).then((release) => (order.push("small"), release));
    await Promise.resolve();
    expect(budget.usage()).toEqual({ inFlight: 40, large: 2, waiting: 2 });
    first();
    first(); // Releasing twice gives back once.
    (await third)();
    (await small)();
    second();
    expect(order).toEqual(["third", "small"]);
    expect(budget.usage()).toEqual({ inFlight: 0, large: 0, waiting: 0 });
  });

  it("caps bytes in flight but lets one read larger than the budget run alone", async () => {
    const budget = limits({ largeBytes: 1_000 });
    const alone = await budget.acquire(500);
    expect(budget.usage().inFlight).toBe(100);
    const next = budget.acquire(1);
    await Promise.resolve();
    expect(budget.usage().waiting).toBe(1);
    alone();
    (await next)();
  });

  it("charges memory per file byte but counts large reads by file size", async () => {
    const budget = limits({ memoryFactor: 3, largeBytes: 30, maxBytes: 100 });
    const first = await budget.acquire(20); // 60 of 100, not large.
    expect(budget.usage()).toEqual({ inFlight: 60, large: 0, waiting: 0 });
    const second = budget.acquire(20); // Another 60 doesn't fit: waits.
    await Promise.resolve();
    expect(budget.usage().waiting).toBe(1);
    first();
    (await second)();
    const large = await budget.acquire(31); // Charged 93 (the whole budget at most), large.
    expect(budget.usage()).toEqual({ inFlight: 93, large: 1, waiting: 0 });
    large();
  });

  it("fails a waiter typed after the wait limit, and drops an aborted one", async () => {
    vi.useFakeTimers();
    try {
      const budget = limits({ maxLarge: 1 });
      const held = await budget.acquire(20);
      const late = budget.acquire(20);
      const assertion = expect(late).rejects.toBeInstanceOf(WorkspaceFullReadBusyError);
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      const controller = new AbortController();
      const cancelled = budget.acquire(20, controller.signal);
      controller.abort(new Error("closed"));
      await expect(cancelled).rejects.toThrow("closed");
      expect(budget.usage()).toMatchObject({ waiting: 0, large: 1 });
      held();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("E4b full read releases its budget and host lease on every exit", () => {
  it("holds the budget through the preview's decode, then gives it back", async () => {
    const budget = limits();
    const bytes = text(8);
    const { port: reader, released } = port(bytes);
    let during: number | undefined;
    const preview = await readFullPreview(reader, { maxBytes: 100, budget }, () => () => {
      during = budget.usage().inFlight;
      return undefined;
    });
    expect(preview).toMatchObject({ contents: "abcdefgh", truncated: false, sha256: sha(bytes) });
    expect(during).toBe(8);
    expect(budget.usage().inFlight).toBe(0);
    expect(released).toEqual([]);
  });

  it("gives back budget and lease when a read fails, is cancelled or stops early", async () => {
    const budget = limits();
    const failing = port(text(8), {
      beforePart: (offset) => {
        if (offset === 4) throw new Error("transport lost");
      },
    });
    await expect(readFullFile(failing.port, { maxBytes: 100, budget })).rejects.toThrow(
      "transport lost",
    );
    expect(failing.released).toEqual([1]);
    const controller = new AbortController();
    const cancelled = port(text(8), {
      beforePart: (offset) => {
        if (offset === 2) controller.abort(new Error("closed"));
      },
    });
    await expect(
      readFullFile(cancelled.port, { maxBytes: 100, budget, signal: controller.signal }),
    ).rejects.toThrow("closed");
    expect(cancelled.released).toEqual([1]);
    const large = port(text(8));
    await expect(readFullFile(large.port, { maxBytes: 4, budget })).resolves.toMatchObject({
      kind: "tooLarge",
    });
    expect(large.released).toEqual([1]);
    expect(budget.usage()).toEqual({ inFlight: 0, large: 0, waiting: 0 });
  });

  it("fails typed once the whole read passes its deadline", async () => {
    const stalled: FullReadPort = {
      partBytes: 2,
      readPart: (_input, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    };
    await expect(readFullFile(stalled, { maxBytes: 100, deadlineMs: 20 })).rejects.toBeInstanceOf(
      WorkspaceFullReadTimedOutError,
    );
  });
});
