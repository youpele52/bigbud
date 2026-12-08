import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import {
  getUsageExternalDataState,
  loadExternalUsageSummary,
  resetUsageExternalDataStateForTests,
  setUsageExternalDataEnabled,
} from "./UsageExternalData.store";

function result(scanComplete: boolean, reportedTokens: number): DesktopExternalUsageSummary {
  return {
    enabled: true,
    scanComplete,
    generatedAt: new Date(0).toISOString(),
    responseCount: reportedTokens,
    providers: [],
    usage: { totals: { usedTokens: reportedTokens } },
  } as unknown as DesktopExternalUsageSummary;
}

async function enable() {
  await setUsageExternalDataEnabled(true, async () => true);
}

afterEach(() => resetUsageExternalDataStateForTests());

describe("progressive external usage store", () => {
  it("coalesces initial summary reads and waits for pushed scan progress", async () => {
    await enable();
    const getSummary = vi
      .fn()
      .mockResolvedValueOnce(result(false, 10))
      .mockResolvedValueOnce(result(false, 25))
      .mockResolvedValueOnce(result(true, 40));

    await Promise.all([
      loadExternalUsageSummary("7d", getSummary, true),
      loadExternalUsageSummary("7d", getSummary, true),
    ]);
    expect(getSummary).toHaveBeenCalledTimes(1);
    expect(getUsageExternalDataState().summaries["7d"]?.usage.totals.usedTokens).toBe(10);
    expect(getUsageExternalDataState().summaries["7d"]?.scanComplete).toBe(false);

    expect(getSummary).toHaveBeenCalledTimes(1);
    expect(getUsageExternalDataState().summaries["7d"]?.usage.totals.usedTokens).toBe(10);
  });

  it("keeps independent selected ranges while sharing in-flight pulls by range", async () => {
    await enable();
    const getSummary = vi.fn(async (range: "24h" | "7d" | "30d" | "all") =>
      result(true, range === "24h" ? 2 : 7),
    );
    await Promise.all([
      loadExternalUsageSummary("24h", getSummary, true),
      loadExternalUsageSummary("7d", getSummary, true),
    ]);
    expect(getUsageExternalDataState().summaries["24h"]?.usage.totals.usedTokens).toBe(2);
    expect(getUsageExternalDataState().summaries["7d"]?.usage.totals.usedTokens).toBe(7);
  });

  it("replaces staged data when a selected range is refreshed", async () => {
    await enable();
    const getSummary = vi
      .fn()
      .mockResolvedValueOnce(result(false, 10))
      .mockResolvedValueOnce(result(false, 3));
    await loadExternalUsageSummary("30d", getSummary, true);
    await loadExternalUsageSummary("30d", getSummary, true);
    expect(getUsageExternalDataState().summaries["30d"]?.usage.totals.usedTokens).toBe(3);
  });

  it("invalidates an in-flight batch when the shared store resets", async () => {
    await enable();
    let finish!: (value: DesktopExternalUsageSummary) => void;
    const request = loadExternalUsageSummary(
      "7d",
      () => new Promise((resolve) => (finish = resolve)),
      true,
    );
    resetUsageExternalDataStateForTests();
    finish(result(false, 99));
    await request;
    expect(getUsageExternalDataState().summaries).toEqual({});
  });

  it("does not publish stale staged results after refresh cancellation or opt-out", async () => {
    await enable();
    let finish!: (value: DesktopExternalUsageSummary) => void;
    const request = loadExternalUsageSummary(
      "7d",
      () => new Promise((resolve) => (finish = resolve)),
      true,
    );
    await setUsageExternalDataEnabled(false, async () => true);
    finish(result(false, 99));
    await request;
    expect(getUsageExternalDataState().summaries).toEqual({});
    expect(getUsageExternalDataState().enabled).toBe(false);
  });
});
