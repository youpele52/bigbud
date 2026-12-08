import { afterEach, describe, expect, it, vi } from "vitest";

const { readExternalUsageSources, readOpenCodeUsageBatch, closeOpenCodeBatchWorker } = vi.hoisted(
  () => ({
    readExternalUsageSources: vi.fn(),
    readOpenCodeUsageBatch: vi.fn(),
    closeOpenCodeBatchWorker: vi.fn(),
  }),
);
vi.mock("./externalUsage.sources.ts", () => ({ readExternalUsageSources }));
vi.mock("./externalUsage.opencode.ts", () => ({
  resolveOpenCodeUsageRoots: () => [],
  readOpenCodeUsageBatch,
  closeOpenCodeBatchWorker,
}));

import {
  getExternalUsageSummary,
  setExternalUsageEnabled,
  setExternalUsageScanLease,
  subscribeExternalUsageProgress,
} from "./externalUsage.ts";

function makePreferences() {
  let value = { externalUsageEnabled: false, externalUsageConsentVersion: 0 };
  return {
    get: () => value,
    update: (next: Partial<typeof value>) => (value = { ...value, ...next }),
  } as never;
}

const emptyScan = { records: [], providers: [], partial: false };

afterEach(async () => {
  readExternalUsageSources.mockReset().mockResolvedValue(emptyScan);
  readOpenCodeUsageBatch.mockReset().mockResolvedValue({
    records: [],
    checkpoint: null,
    done: true,
    detected: false,
    partial: false,
  });
  closeOpenCodeBatchWorker.mockReset();
  await setExternalUsageEnabled(makePreferences(), false, async () => false);
});

describe("desktop external-usage scan scheduler", () => {
  it("finishes many bounded batches from one visible lease without renderer continuations", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    readExternalUsageSources.mockResolvedValue(emptyScan);
    await getExternalUsageSummary(preferences, "7d");
    const checkpoint = {
      version: 1 as const,
      range: "7d" as const,
      generatedAtMs: 1,
      files: [],
      fileIndex: 0,
      tableIndex: 0,
      cursorRowid: null,
      cursorCreated: null,
    };
    readOpenCodeUsageBatch.mockImplementation(
      async (_roots, _range, _time, _position, canContinue) => {
        const page = readOpenCodeUsageBatch.mock.calls.length;
        if (!(canContinue as () => boolean)()) {
          return { records: [], checkpoint, done: false, detected: true, partial: false };
        }
        return {
          records: [],
          checkpoint: page >= 8 ? null : checkpoint,
          done: page >= 8,
          detected: true,
          partial: false,
        };
      },
    );
    const startedAt = Date.now();
    setExternalUsageScanLease(preferences, "main-window:usage-page", "7d");
    await vi.waitFor(() => expect(readOpenCodeUsageBatch).toHaveBeenCalledTimes(8), {
      timeout: 500,
    });
    expect(Date.now() - startedAt).toBeLessThan(400);
    expect(closeOpenCodeBatchWorker).toHaveBeenCalledOnce();
  });

  it("pauses without consuming a completed page after the last visible lease ends", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    readExternalUsageSources.mockResolvedValue(emptyScan);
    await getExternalUsageSummary(preferences, "7d");
    let finishPage!: (result: unknown) => void;
    let canContinuePage!: () => boolean;
    readOpenCodeUsageBatch.mockImplementationOnce(
      async (_roots, _range, _time, _checkpoint, shouldContinue) => {
        canContinuePage = shouldContinue as () => boolean;
        return new Promise((resolve) => (finishPage = resolve));
      },
    );
    const progress = vi.fn();
    const unsubscribe = subscribeExternalUsageProgress(progress);
    setExternalUsageScanLease(preferences, "main-window:usage-panel", "7d");
    await vi.waitFor(() => expect(readOpenCodeUsageBatch).toHaveBeenCalledOnce());
    expect(canContinuePage()).toBe(true);
    setExternalUsageScanLease(preferences, "main-window:usage-panel", null);
    expect(canContinuePage()).toBe(false);
    expect(closeOpenCodeBatchWorker).toHaveBeenCalledOnce();
    finishPage({
      records: [
        {
          id: "discarded-page",
          timestamp: new Date().toISOString(),
          provider: "opencode",
          model: "synthetic",
          inputTokens: 10,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      checkpoint: null,
      done: true,
      detected: true,
      partial: false,
    });
    const paused = await getExternalUsageSummary(preferences, "7d");
    expect(paused.usage.totals.usedTokens).toBe(0);
    expect(paused.scanComplete).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(progress).not.toHaveBeenCalled();
    unsubscribe();
  });
});
