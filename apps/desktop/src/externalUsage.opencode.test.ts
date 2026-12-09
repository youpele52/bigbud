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

import { getExternalUsageSummary, setExternalUsageEnabled } from "./externalUsage.ts";

function makePreferences(initial = false) {
  let value = { externalUsageEnabled: initial, externalUsageConsentVersion: initial ? 2 : 0 };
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
  await setExternalUsageEnabled(makePreferences(true), false, async () => false);
});

describe("desktop OpenCode usage batches", () => {
  it("returns provider totals first, then resumes bounded OpenCode batches", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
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
    const now = new Date();
    readExternalUsageSources.mockResolvedValueOnce({
      records: [
        {
          id: "claude-1",
          timestamp: new Date(now.getTime() - 2_000).toISOString(),
          provider: "claude",
          model: "claude-model",
          inputTokens: 3,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      providers: [
        { provider: "claude", status: "available", responseCount: 1, detail: "Synthetic." },
      ],
      partial: false,
    });
    const firstRecord = {
      id: "open-code-1",
      timestamp: new Date(now.getTime() - 1_000).toISOString(),
      provider: "opencode" as const,
      model: "model-a",
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const secondRecord = { ...firstRecord, id: "open-code-2", inputTokens: 5, outputTokens: 1 };
    readOpenCodeUsageBatch
      .mockResolvedValueOnce({
        records: [firstRecord],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      })
      .mockResolvedValueOnce({
        records: [secondRecord],
        checkpoint: null,
        done: true,
        detected: true,
        partial: false,
      });
    const base = await getExternalUsageSummary(preferences, "7d");
    expect(base.scanComplete).toBe(false);
    expect(base.usage.totals.usedTokens).toBe(4);
    expect(base.usage.providers[0]?.id).toBe("claude");
    expect(readOpenCodeUsageBatch).not.toHaveBeenCalled();
    const staged = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(staged.scanComplete).toBe(false);
    expect(staged.usage.totals.usedTokens).toBe(16);
    const complete = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(complete.scanComplete).toBe(true);
    expect(complete.usage.totals.usedTokens).toBe(22);
    expect(readOpenCodeUsageBatch).toHaveBeenNthCalledWith(
      2,
      expect.any(Array),
      "7d",
      expect.any(Number),
      checkpoint,
      expect.any(Function),
    );
    expect(readExternalUsageSources).toHaveBeenCalledOnce();
  });

  it("discards accumulated totals on a database reset and restarts without double counting", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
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
    const repeated = {
      id: "record-a",
      timestamp: new Date().toISOString(),
      provider: "opencode" as const,
      model: "model-a",
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    readOpenCodeUsageBatch
      .mockResolvedValueOnce({
        records: [repeated],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      })
      .mockResolvedValueOnce({
        records: [],
        checkpoint: null,
        done: false,
        detected: true,
        partial: true,
        reset: true,
      })
      .mockResolvedValueOnce({
        records: [repeated],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      })
      .mockResolvedValueOnce({
        records: [{ ...repeated, inputTokens: 99 }],
        checkpoint: null,
        done: true,
        detected: true,
        partial: false,
      });
    const initial = await getExternalUsageSummary(preferences, "7d");
    expect(initial.usage.totals.usedTokens).toBe(0);
    const first = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(first.usage.totals.usedTokens).toBe(12);
    const reset = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(reset.scanComplete).toBe(false);
    expect(reset.usage.totals.usedTokens).toBe(0);
    const restarted = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(restarted.scanComplete).toBe(false);
    expect(restarted.usage.totals.usedTokens).toBe(12);
    const duplicate = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(duplicate.scanComplete).toBe(true);
    expect(duplicate.usage.totals.usedTokens).toBe(12);
    expect(readOpenCodeUsageBatch.mock.calls[0]?.[2]).toBe(
      readOpenCodeUsageBatch.mock.calls[2]?.[2],
    );
  });

  it("serializes concurrent continuation pulls across the shared main scan", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    await getExternalUsageSummary(preferences, "7d");
    await getExternalUsageSummary(preferences, "24h");
    let inFlight = 0;
    let maximumInFlight = 0;
    readOpenCodeUsageBatch.mockImplementation(async () => {
      inFlight += 1;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { records: [], checkpoint: null, done: true, detected: false, partial: false };
    });
    await Promise.all([
      getExternalUsageSummary(preferences, "7d", false, true),
      getExternalUsageSummary(preferences, "24h", false, true),
    ]);
    expect(maximumInFlight).toBe(1);
  });

  it("preserves per-range checkpoints across range changes and resets only on explicit refresh", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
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
    const record = {
      id: "stable-opencode-id",
      timestamp: new Date().toISOString(),
      provider: "opencode" as const,
      model: "model-a",
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    readOpenCodeUsageBatch
      .mockResolvedValueOnce({
        records: [record],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      })
      .mockResolvedValueOnce({
        records: [record],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      })
      .mockResolvedValueOnce({
        records: [record],
        checkpoint,
        done: false,
        detected: true,
        partial: false,
      });
    await getExternalUsageSummary(preferences, "7d");
    await getExternalUsageSummary(preferences, "7d", false, true);
    await getExternalUsageSummary(preferences, "24h");
    const resumed = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(resumed.usage.totals.usedTokens).toBe(12);
    expect(readOpenCodeUsageBatch.mock.calls[1]?.[3]).toEqual(checkpoint);

    const refreshedBase = await getExternalUsageSummary(preferences, "7d", true);
    expect(refreshedBase.usage.totals.usedTokens).toBe(0);
    const refreshed = await getExternalUsageSummary(preferences, "7d", false, true);
    expect(refreshed.usage.totals.usedTokens).toBe(12);
    expect(readOpenCodeUsageBatch.mock.calls[2]?.[3]).toBeNull();
    expect(readOpenCodeUsageBatch.mock.calls[0]?.[2]).not.toBe(
      readOpenCodeUsageBatch.mock.calls[2]?.[2],
    );
  });

  it("waits for an active page before refreshing so discarded totals cannot be counted twice", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    readExternalUsageSources.mockResolvedValue(emptyScan);
    await getExternalUsageSummary(preferences, "7d");
    let finishPage!: (result: unknown) => void;
    readOpenCodeUsageBatch.mockImplementationOnce(
      () => new Promise((resolve) => (finishPage = resolve)),
    );
    const runningPage = getExternalUsageSummary(preferences, "7d", false, true);
    await vi.waitFor(() => expect(readOpenCodeUsageBatch).toHaveBeenCalledOnce());
    const refresh = getExternalUsageSummary(preferences, "7d", true);
    finishPage({
      records: [
        {
          id: "old-page",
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
    await runningPage;
    const refreshed = await refresh;
    expect(refreshed.scanComplete).toBe(false);
    expect(refreshed.usage.totals.usedTokens).toBe(0);
    expect(readOpenCodeUsageBatch).toHaveBeenCalledOnce();
  });

  it("stops after repeated database resets instead of polling forever", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    readOpenCodeUsageBatch.mockResolvedValue({
      records: [],
      checkpoint: null,
      done: false,
      detected: true,
      partial: true,
      reset: true,
    });
    await getExternalUsageSummary(preferences, "30d");
    await getExternalUsageSummary(preferences, "30d", false, true);
    await getExternalUsageSummary(preferences, "30d", false, true);
    const result = await getExternalUsageSummary(preferences, "30d", false, true);
    expect(result.scanComplete).toBe(true);
    expect(result.providers.find((provider) => provider.provider === "opencode")?.status).toBe(
      "partial",
    );
    expect(readOpenCodeUsageBatch).toHaveBeenCalledTimes(3);
  });
});
