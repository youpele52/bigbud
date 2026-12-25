import { deferred } from "./Usage.polling.fixture";
import "../../index.css";
import { makeProgressFixture } from "./UsageExternalData.progress.fixture";
import type { DesktopBridge } from "@bigbud/contracts";
import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ReactNode } from "react";
import type { ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const { getUsageSummary } = vi.hoisted(() => ({ getUsageSummary: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, className }: { children: ReactNode; to: string; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("~/rpc/nativeApi", () => {
  const api = { server: { getUsageSummary } };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});
vi.mock("~/rpc/serverState", () => ({
  useServerProviders: () => [],
  useServerConfig: () => ({}),
}));

import { UsagePanel } from "./UsagePanel";
import {
  getUsageExternalDataState,
  resetUsageExternalDataStateForTests,
} from "./UsageExternalData.store";

function summary(input: {
  readonly range: ServerUsageRange;
  readonly tokens: number;
  readonly provider: string;
  readonly model: string;
  readonly turnCount?: number;
}): ServerUsageSummaryResult {
  const entry = {
    id: input.provider,
    label: input.provider,
    usedTokens: input.tokens,
    turnCount: input.turnCount ?? 1,
  };
  const modelEntry = {
    id: input.model,
    label: input.model,
    usedTokens: input.tokens,
    turnCount: input.turnCount ?? 1,
  };
  const totals = {
    usedTokens: input.tokens,
    inputTokens: input.tokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    turnCount: input.turnCount ?? 1,
  };
  return {
    range: input.range,
    generatedAt: "2026-12-01T10:00:00Z",
    historyStatus: "ready",
    providerCoverage: [],
    totals,
    buckets: [
      {
        ...totals,
        bucketStart: "2026-12-01T00:00:00Z",
        providers: [{ id: input.provider, usedTokens: input.tokens }],
        models: [{ id: input.model, usedTokens: input.tokens }],
      },
    ],
    providers: [entry],
    models: [modelEntry],
    favoriteProvider: entry,
    favoriteModel: modelEntry,
    favoriteMode: null,
    streakDays: 12,
  };
}

const internal = summary({ range: "24h", tokens: 500, provider: "codex", model: "internal-model" });
const providerOnly = summary({
  range: "24h",
  tokens: 25,
  provider: "claudeAgent",
  model: "provider-model",
  turnCount: 0,
});
const providerResponse: DesktopExternalUsageSummary = {
  enabled: true,
  generatedAt: providerOnly.generatedAt,
  responseCount: 1,
  providers: [
    { provider: "claude", status: "available", responseCount: 1, detail: "Local source." },
  ],
  usage: providerOnly,
};

let mounted: Awaited<ReturnType<typeof render>> | undefined;
let progress = makeProgressFixture();
let originalBridge: DesktopBridge | undefined;

beforeEach(() => {
  progress = makeProgressFixture();
  resetUsageExternalDataStateForTests();
  originalBridge = window.desktopBridge;
  getUsageSummary.mockReset().mockResolvedValue(internal);
  window.desktopBridge = {
    getWindowRole: () => "main",
    externalUsage: {
      ...progress,
      getEnabled: async () => false,
      getSummary: async (range: ServerUsageRange) => ({
        ...providerResponse,
        usage: { ...providerOnly, range },
      }),
      setEnabled: async (enabled: boolean) => enabled,
    },
  } as unknown as DesktopBridge;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
  resetUsageExternalDataStateForTests();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("compact provider-only Usage", () => {
  it("switches the existing overview card without adding the bigbud ledger", async () => {
    mounted = await render(<UsagePanel visible />);
    const overview = page.getByRole("region", { name: "Usage overview" });
    await expect.element(overview.getByText("500", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("Streak", { exact: true })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(overview.getByText("25", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("Streak", { exact: true })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("500");
    expect(getUsageSummary).toHaveBeenCalledOnce();
  });

  it("explains reported totals and keeps uncombined native counters in collapsed coverage", async () => {
    const bridge = window.desktopBridge!;
    window.desktopBridge = {
      ...bridge,
      externalUsage: {
        ...bridge.externalUsage!,
        getSummary: async () => ({
          ...providerResponse,
          providers: [
            {
              provider: "cursor",
              status: "partial",
              responseCount: 1,
              detail: "Local assistant replies with token counters.",
              uncombinedCounters: [
                { field: "input_tokens", value: 120 },
                { field: "cached_tokens", value: 40 },
              ],
            },
          ],
        }),
      },
    };
    mounted = await render(<UsagePanel visible />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect
      .element(page.getByText("Tokens are shown as reported. Providers count them differently."))
      .toBeVisible();
    const raw = page.getByText(/Observed counters, not added together/);
    await expect.element(raw).not.toBeVisible();
    await userEvent.click(page.getByText("Coverage details"));
    await expect.element(raw).toMatchTextContent("input_tokens: 120, cached_tokens: 40");
    await expect.element(page.getByText(/only non-overlapping counters are added/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Show bigbud usage" }));
    await expect.element(raw).not.toBeInTheDocument();
  });

  it("keeps aggregate-only provider totals without falling back to the internal panel", async () => {
    const bridge = window.desktopBridge!;
    window.desktopBridge = {
      ...bridge,
      externalUsage: {
        ...bridge.externalUsage!,
        getSummary: async (range) => ({
          ...providerResponse,
          providers: [
            {
              provider: "muse",
              status: "available",
              responseCount: null,
              granularity: "aggregate",
              detail: "Lifetime provider total.",
            },
          ],
          usage: {
            ...summary({ range, tokens: 25, provider: "muse", model: "muse-model", turnCount: 0 }),
            buckets: [],
          },
        }),
      },
    };
    mounted = await render(<UsagePanel visible />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect
      .element(
        page.getByRole("region", { name: "Usage overview" }).getByText("25", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Usage overview" }))
      .not.toMatchTextContent("500");
    await userEvent.click(page.getByText("Coverage details"));
    await expect
      .element(page.getByText("Choose All to include session totals without dated usage."))
      .toBeVisible();
  });

  it("requires consent before local reads and restores internal data after opt-out", async () => {
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn(async (range: ServerUsageRange) => ({
      ...providerResponse,
      providers: [
        {
          provider: "pi" as const,
          status: "no-data" as const,
          responseCount: null,
          detail: "No local records.",
        },
      ],
      usage: {
        ...summary({ range, tokens: 0, provider: "pi", model: "no-data", turnCount: 0 }),
        providers: [],
        models: [],
        buckets: [],
        favoriteProvider: null,
        favoriteModel: null,
      },
    }));
    const setEnabled = vi.fn(async (enabled: boolean) => enabled);
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary, setEnabled },
    };
    mounted = await render(<UsagePanel visible />);
    expect(getSummary).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(page.getByText(/No local token total is available/)).toBeVisible();
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(getSummary).toHaveBeenCalledExactlyOnceWith("24h", false);
    await expect
      .element(page.getByRole("region", { name: "Usage overview" }))
      .not.toMatchTextContent("500");
    await userEvent.click(page.getByRole("button", { name: "Show bigbud usage" }));
    await expect
      .element(
        page.getByRole("region", { name: "Usage overview" }).getByText("500", { exact: true }),
      )
      .toBeVisible();
    expect(getSummary).toHaveBeenCalledExactlyOnceWith("24h", false);
  });
  it("pauses an incomplete scan while hidden and resumes its checkpoint on reopen", async () => {
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn().mockResolvedValue({
      ...providerResponse,
      scanComplete: false,
      usage: summary({
        range: "24h",
        tokens: 11,
        provider: "opencode",
        model: "local-model",
        turnCount: 0,
      }),
    });
    window.desktopBridge = {
      ...bridge,
      externalUsage: {
        ...bridge.externalUsage!,
        getEnabled: async () => true,
        getSummary,
      },
    };
    mounted = await render(<UsagePanel visible />);
    const overview = page.getByRole("region", { name: "Usage overview" });
    await expect.element(overview.getByText("11", { exact: true })).toBeVisible();
    await mounted.rerender(<UsagePanel visible={false} />);
    expect(progress.setScanLease).toHaveBeenLastCalledWith(expect.any(String), null);
    expect(getSummary).toHaveBeenCalledOnce();
    await mounted.rerender(<UsagePanel visible />);
    expect(progress.setScanLease).toHaveBeenLastCalledWith(expect.any(String), "24h");
    progress.emit("24h", {
      ...providerResponse,
      scanComplete: true,
      usage: summary({
        range: "24h",
        tokens: 25,
        provider: "opencode",
        model: "local-model",
        turnCount: 0,
      }),
    });
    await expect.element(overview.getByText("25", { exact: true })).toBeVisible();
    expect(getSummary).toHaveBeenNthCalledWith(1, "24h", false);
    expect(getSummary).toHaveBeenCalledOnce();
  });

  it.each(["2026-12-01T09:59:00Z", providerResponse.generatedAt])(
    "retains completed progress over late partial data at %s",
    async (generatedAt) => {
      vi.useFakeTimers();
      const pending = deferred<DesktopExternalUsageSummary>();
      const bridge = window.desktopBridge!;
      const getSummary = vi
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(providerResponse);
      window.desktopBridge = {
        ...bridge,
        externalUsage: { ...bridge.externalUsage!, getEnabled: async () => true, getSummary },
      };
      mounted = await render(<UsagePanel visible />);
      await vi.waitFor(() => expect(getSummary).toHaveBeenCalledOnce());
      progress.emit("24h", { ...providerResponse, scanComplete: true });
      pending.resolve({ ...providerResponse, generatedAt, scanComplete: false, usage: internal });
      await vi.advanceTimersByTimeAsync(0);
      expect(getUsageExternalDataState().pendingRanges).toEqual([]);
      expect(getUsageExternalDataState().summaries["24h"]?.scanComplete).toBe(true);
      await expect
        .element(
          page.getByRole("region", { name: "Usage overview" }).getByText("25", { exact: true }),
        )
        .toBeVisible();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(getSummary).toHaveBeenNthCalledWith(2, "24h", true);
    },
  );

  it("reloads on panel reopen and reveals manual refresh after three visible minutes", async () => {
    vi.useFakeTimers();
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn(
      async (range: ServerUsageRange): Promise<DesktopExternalUsageSummary> => ({
        ...providerResponse,
        usage: { ...providerOnly, range },
      }),
    );
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary },
    };
    mounted = await render(<UsagePanel visible />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(page.getByRole("button", { name: "Show bigbud usage" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Refresh local history" }))
      .not.toBeInTheDocument();
    expect(getSummary).toHaveBeenCalledOnce();

    await mounted.rerender(<UsagePanel visible={false} />);
    await mounted.rerender(<UsagePanel visible />);
    await expect
      .element(
        page.getByRole("region", { name: "Usage overview" }).getByText("25", { exact: true }),
      )
      .toBeVisible();
    expect(getSummary).toHaveBeenCalledTimes(2);
    await expect
      .element(page.getByRole("button", { name: "Refresh local history" }))
      .not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    await expect.element(page.getByRole("button", { name: "Refresh local history" })).toBeVisible();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(getSummary).toHaveBeenNthCalledWith(3, "24h", true);
    await mounted.rerender(<UsagePanel visible={false} />);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(getSummary).toHaveBeenCalledTimes(3);
  });
});
