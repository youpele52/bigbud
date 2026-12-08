import "../../index.css";
import { makeProgressFixture } from "./UsageExternalData.progress.fixture";
import type { DesktopBridge } from "@bigbud/contracts";
import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerUsageRange, ServerUsageSummaryResult } from "@bigbud/contracts/server/usage.ts";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const { getUsageSummary, state } = vi.hoisted(() => ({
  getUsageSummary: vi.fn(),
  state: { providers: [] as ServerProvider[] },
}));
vi.mock("~/rpc/nativeApi", () => {
  const api = { server: { getUsageSummary } };
  return { readNativeApi: () => api, ensureNativeApi: () => api };
});
vi.mock("~/rpc/serverState", () => ({
  useServerProviders: () => state.providers,
  useServerConfig: () => ({}),
}));
vi.mock("../standalone/StandaloneChatPageShell", () => ({
  StandaloneChatPageShell: ({ header, children }: { header: ReactNode; children: ReactNode }) => (
    <div>
      {header}
      {children}
    </div>
  ),
}));
vi.mock("../standalone/StandaloneChatPageHeader", () => ({
  StandaloneChatPageHeader: ({ title, actions }: { title: string; actions: ReactNode }) => (
    <header>
      {title}
      {actions}
    </header>
  ),
}));

import { UsagePage } from "./UsagePage";
import {
  getUsageExternalDataState,
  resetUsageExternalDataStateForTests,
} from "./UsageExternalData.store";

function makeSummary(input: {
  readonly tokens: number;
  readonly provider: string;
  readonly model: string;
  readonly bucketStart: string;
  readonly turnCount?: number;
}): ServerUsageSummaryResult {
  const totals = {
    usedTokens: input.tokens,
    inputTokens: input.tokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    turnCount: input.turnCount ?? 1,
  };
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
  return {
    range: "7d",
    generatedAt: "2026-12-01T10:00:00Z",
    historyStatus: "ready",
    providerCoverage: [],
    totals,
    buckets: [
      {
        ...totals,
        bucketStart: input.bucketStart,
        providers: [{ id: input.provider, usedTokens: input.tokens }],
        models: [{ id: input.model, usedTokens: input.tokens }],
      },
    ],
    providers: [entry],
    models: [modelEntry],
    favoriteProvider: entry,
    favoriteModel: modelEntry,
    favoriteMode: null,
    streakDays: input.turnCount === 0 ? 0 : 11,
  };
}

const internal = makeSummary({
  tokens: 1_000,
  provider: "codex",
  model: "internal-model",
  bucketStart: "2026-11-30T00:00:00Z",
});
const providerOnly = makeSummary({
  tokens: 27,
  provider: "claudeAgent",
  model: "external-model",
  bucketStart: "2026-12-01T00:00:00Z",
  turnCount: 0,
});
const providerSummary: DesktopExternalUsageSummary = {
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
  state.providers = [];
  window.desktopBridge = {
    getWindowRole: () => "main",
    externalUsage: {
      ...progress,
      getEnabled: async () => false,
      getSummary: async (range: ServerUsageRange) => ({
        ...providerSummary,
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

describe("Usage provider source charts", () => {
  it("switches existing cards, buckets, and breakdowns exclusively between datasets", async () => {
    mounted = await render(<UsagePage />);
    const overview = page.getByRole("region", { name: "Overview" });
    await expect.element(overview.getByText("1,000", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("Streak", { exact: true })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(overview.getByText("27", { exact: true })).toBeVisible();
    await expect.element(overview.getByText("Streak", { exact: true })).not.toBeInTheDocument();
    await expect
      .element(
        page
          .getByRole("region", { name: "Providers & models" })
          .getByText("Claude", { exact: true }),
      )
      .toBeVisible();
    const activity = page.getByRole("region", { name: "Activity" });
    await expect.element(activity.getByText("Tokens per day")).toBeVisible();
    expect(activity.element().textContent).not.toContain("Turns");
    expect(document.body.textContent).not.toContain("1,000");
    expect(getUsageSummary).toHaveBeenCalledOnce();

    await userEvent.click(page.getByRole("button", { name: "Show bigbud usage" }));
    await expect.element(overview.getByText("1,000", { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain("27 tokens");
    expect(getUsageSummary).toHaveBeenCalledTimes(2);
    await expect
      .element(page.getByRole("region", { name: "Providers & models" }))
      .not.toHaveTextContent("Claude");
  });

  it("renders staged local data and receives desktop progress without requesting the next batch", async () => {
    const bridge = window.desktopBridge!;
    let resolveFirst!: (summary: DesktopExternalUsageSummary) => void;
    const stage = (tokens: number, scanComplete: boolean): DesktopExternalUsageSummary => ({
      ...providerSummary,
      scanComplete,
      usage: makeSummary({
        tokens,
        provider: "opencode",
        model: "local-model",
        bucketStart: "2026-12-01T00:00:00Z",
        turnCount: 0,
      }),
    });
    const staged = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<DesktopExternalUsageSummary>((resolve) => (resolveFirst = resolve)),
      );
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary: staged },
    };
    mounted = await render(<UsagePage />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf("function"));
    expect(staged).toHaveBeenCalledOnce();
    resolveFirst(stage(11, false));
    await vi.waitFor(() =>
      expect(getUsageExternalDataState().summaries["7d"]?.usage.totals.usedTokens).toBe(11),
    );
    const overview = page.getByRole("region", { name: "Overview" });
    await expect.element(overview.getByText("11", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/Scanning local history in bounded batches/)).toBeVisible();
    progress.emit("7d", stage(27, true));
    await expect.element(overview.getByText("27", { exact: true })).toBeVisible();
    expect(staged).toHaveBeenNthCalledWith(1, "7d", false);
    expect(staged).toHaveBeenCalledOnce();
  });

  it("does not fall back to bigbud data when provider usage cannot be read", async () => {
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn(async () => {
      throw new Error("local provider logs unavailable");
    });
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary },
    };
    mounted = await render(<UsagePage />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(page.getByText(/Local history could not be loaded/)).toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Overview" }))
      .not.toHaveTextContent("1,000");
    expect(getUsageSummary).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Refresh local history" }));
    await expect.element(page.getByText(/Local history could not be loaded/)).toBeVisible();
    expect(getSummary).toHaveBeenCalledTimes(2);
  });

  it("refreshes the local snapshot while preserving the selected provider dataset", async () => {
    vi.useFakeTimers();
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn(
      async (range: ServerUsageRange): Promise<DesktopExternalUsageSummary> => ({
        ...providerSummary,
        usage: { ...providerOnly, range },
      }),
    );
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary },
    };
    mounted = await render(<UsagePage />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect
      .element(page.getByRole("region", { name: "Overview" }).getByText("27", { exact: true }))
      .toBeVisible();
    expect(getSummary).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    await userEvent.click(page.getByRole("button", { name: "Refresh local history" }));
    await expect
      .element(page.getByRole("region", { name: "Overview" }).getByText("27", { exact: true }))
      .toBeVisible();
    expect(getSummary).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("1,000");
  });

  it("keeps aggregate-only totals in split view without inventing activity timestamps", async () => {
    const bridge = window.desktopBridge!;
    window.desktopBridge = {
      ...bridge,
      externalUsage: {
        ...bridge.externalUsage!,
        getSummary: async (range) => ({
          ...providerSummary,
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
            ...makeSummary({
              tokens: 27,
              provider: "muse",
              model: "muse-model",
              bucketStart: "2026-12-01T00:00:00Z",
              turnCount: 0,
            }),
            range,
            buckets: [],
          },
        }),
      },
    };
    mounted = await render(<UsagePage />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect
      .element(page.getByRole("region", { name: "Overview" }).getByText("27", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("No timestamped local history is available."))
      .toBeVisible();
    await expect
      .element(
        page
          .getByRole("region", { name: "Providers & models" })
          .getByRole("heading", { name: "Providers", exact: true }),
      )
      .toBeVisible();
    expect(document.body.textContent).not.toContain("1,000");
  });

  it("shows a reported zero separately from missing provider data", async () => {
    const bridge = window.desktopBridge!;
    window.desktopBridge = {
      ...bridge,
      externalUsage: {
        ...bridge.externalUsage!,
        getSummary: async (range) => ({
          ...providerSummary,
          providers: [
            { provider: "pi", status: "available", responseCount: 1, detail: "Reported zero." },
          ],
          usage: {
            ...makeSummary({
              tokens: 0,
              provider: "pi",
              model: "zero-model",
              bucketStart: "2026-12-01T00:00:00Z",
              turnCount: 0,
            }),
            range,
          },
        }),
      },
    };
    mounted = await render(<UsagePage />);
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect
      .element(page.getByRole("region", { name: "Overview" }).getByText("0", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("region", { name: "Overview" }))
      .not.toHaveTextContent("No local history records are available");
  });

  it("distinguishes empty coverage from a reported zero and requires consent before reads", async () => {
    const bridge = window.desktopBridge!;
    const getSummary = vi.fn(
      async (range: ServerUsageRange): Promise<DesktopExternalUsageSummary> => ({
        ...providerSummary,
        providers: [
          { provider: "pi", status: "no-data", responseCount: null, detail: "No local records." },
        ],
        usage: {
          ...providerOnly,
          range,
          totals: { ...providerOnly.totals, usedTokens: 0 },
          providers: [],
          models: [],
          buckets: [],
          favoriteProvider: null,
          favoriteModel: null,
        },
      }),
    );
    const setEnabled = vi.fn(async (enabled: boolean) => enabled);
    window.desktopBridge = {
      ...bridge,
      externalUsage: { ...bridge.externalUsage!, getSummary, setEnabled },
    };
    mounted = await render(<UsagePage />);
    expect(getSummary).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Show local history" }));
    await expect.element(page.getByText(/No local history records are available/)).toBeVisible();
    expect(setEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(getSummary).toHaveBeenCalledExactlyOnceWith("7d", false);
    expect(document.body.textContent).not.toContain("1,000");
    await userEvent.click(page.getByRole("button", { name: "Show bigbud usage" }));
    await expect
      .element(page.getByRole("region", { name: "Overview" }).getByText("1,000", { exact: true }))
      .toBeVisible();
    expect(getSummary).toHaveBeenCalledExactlyOnceWith("7d", false);
  });
});
