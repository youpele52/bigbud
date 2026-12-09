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
  getExternalUsageEnabled,
  getExternalUsageSummary,
  setExternalUsageEnabled,
} from "./externalUsage.ts";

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
  closeOpenCodeBatchWorker.mockReset();
  readOpenCodeUsageBatch.mockReset().mockResolvedValue({
    records: [],
    checkpoint: null,
    done: true,
    detected: false,
    partial: false,
  });
  await setExternalUsageEnabled(makePreferences(true), false, async () => false);
});

describe("desktop provider usage consent and memory lifecycle", () => {
  it("does not enable local reads without explicit consent", async () => {
    const preferences = makePreferences();
    const confirm = vi.fn(async () => false);
    expect(getExternalUsageEnabled(preferences)).toBe(false);
    expect(await setExternalUsageEnabled(preferences, true, confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(getExternalUsageEnabled(preferences)).toBe(false);
    expect(readExternalUsageSources).not.toHaveBeenCalled();
    await expect(getExternalUsageSummary(preferences, "7d")).rejects.toThrow("not enabled");
    expect(readExternalUsageSources).not.toHaveBeenCalled();
  });

  it("asks once across views and re-enables, but never trusts a previous launch's consent", async () => {
    const preferences = makePreferences(true);
    expect(getExternalUsageEnabled(preferences)).toBe(false);
    await expect(getExternalUsageSummary(preferences, "7d")).rejects.toThrow("not enabled");
    const confirm = vi.fn(async () => true);
    const both = await Promise.all([
      setExternalUsageEnabled(preferences, true, confirm),
      setExternalUsageEnabled(preferences, true, confirm),
    ]);
    expect(both).toEqual([true, true]);
    await setExternalUsageEnabled(preferences, false, confirm);
    expect(await setExternalUsageEnabled(preferences, true, confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(getExternalUsageEnabled(makePreferences(true))).toBe(false);
    expect(readExternalUsageSources).not.toHaveBeenCalled();
  });

  it("discards a pending decision after opting out", async () => {
    const preferences = makePreferences();
    let approve!: (decision: boolean) => void;
    const request = setExternalUsageEnabled(
      preferences,
      true,
      () =>
        new Promise((resolve) => {
          approve = resolve;
        }),
    );
    await Promise.resolve();
    await setExternalUsageEnabled(preferences, false, async () => false);
    approve(true);
    expect(await request).toBe(false);
    expect(getExternalUsageEnabled(preferences)).toBe(false);
  });

  it("reads only after accepted consent and reuses the bounded normalized snapshot across ranges", async () => {
    const preferences = makePreferences();
    const confirm = vi.fn(async () => true);
    expect(await setExternalUsageEnabled(preferences, true, confirm)).toBe(true);
    expect(getExternalUsageEnabled(preferences)).toBe(true);
    const day = await getExternalUsageSummary(preferences, "24h");
    const week = await getExternalUsageSummary(preferences, "7d");
    expect(day.usage.range).toBe("24h");
    expect(week.usage.range).toBe("7d");
    expect(readExternalUsageSources).toHaveBeenCalledOnce();
    await getExternalUsageSummary(preferences, "30d", true);
    expect(readExternalUsageSources).toHaveBeenCalledTimes(2);
  });

  it("coalesces overlapping refreshes from the full page and panel", async () => {
    const prefs = makePreferences();
    await setExternalUsageEnabled(prefs, true, async () => true);
    let finish!: (value: typeof emptyScan) => void;
    readExternalUsageSources.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const reads = [
      getExternalUsageSummary(prefs, "7d", true),
      getExternalUsageSummary(prefs, "24h", true),
    ];
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    finish(emptyScan);
    expect((await Promise.all(reads)).map((result) => result.usage.range)).toEqual(["7d", "24h"]);
    expect(readExternalUsageSources).toHaveBeenCalledOnce();
  });

  it("cancels the in-flight scan generation and rejects its result on opt-out", async () => {
    const preferences = makePreferences();
    await setExternalUsageEnabled(preferences, true, async () => true);
    let finish!: (value: typeof emptyScan) => void;
    let canContinue!: () => boolean;
    readExternalUsageSources.mockImplementationOnce((_home, shouldContinue) => {
      canContinue = shouldContinue;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const summary = getExternalUsageSummary(preferences, "7d");
    await vi.waitFor(() => expect(canContinue).toBeTypeOf("function"));
    expect(canContinue()).toBe(true);
    await setExternalUsageEnabled(preferences, false, async () => false);
    expect(canContinue()).toBe(false);
    finish(emptyScan);
    await expect(summary).rejects.toThrow("disabled while reading");
    expect(getExternalUsageEnabled(preferences)).toBe(false);
  });
});
