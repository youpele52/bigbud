import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { readExternalUsageSources, readOpenCodeUsageBatch, resolveOpenCodeUsageRoots } = vi.hoisted(
  () => ({
    readExternalUsageSources: vi.fn(),
    readOpenCodeUsageBatch: vi.fn(),
    resolveOpenCodeUsageRoots: vi.fn(),
  }),
);
vi.mock("./externalUsage.sources.ts", () => ({ readExternalUsageSources }));
vi.mock("./externalUsage.opencode.ts", () => ({
  closeOpenCodeBatchWorker: vi.fn(),

  resolveOpenCodeUsageRoots,
  readOpenCodeUsageBatch,
}));

import { getExternalUsageSummary, setExternalUsageEnabled } from "./externalUsage.ts";

const preferences = () => {
  let enabled = false;
  return {
    get: () => ({ externalUsageEnabled: enabled, externalUsageConsentVersion: enabled ? 2 : 0 }),
    update: (next: { externalUsageEnabled: boolean }) => {
      enabled = next.externalUsageEnabled;
    },
  } as never;
};

beforeEach(() => {
  readExternalUsageSources
    .mockReset()
    .mockResolvedValue({ records: [], providers: [], partial: false });
  readOpenCodeUsageBatch.mockReset().mockResolvedValue({
    records: [],
    checkpoint: null,
    done: true,
    detected: false,
    partial: false,
  });
  resolveOpenCodeUsageRoots.mockReset().mockReturnValue(["/owned/profile/data/opencode"]);
});

afterEach(() => vi.unstubAllEnvs());

describe("owned OpenCode profile usage scan", () => {
  it("does not resolve the local profile until usage consent is enabled", async () => {
    const loadProfile = vi.fn(async () => "/owned/profile");
    await expect(
      getExternalUsageSummary(preferences(), "30d", false, true, loadProfile),
    ).rejects.toThrow("Provider usage is not enabled.");
    expect(loadProfile).not.toHaveBeenCalled();
  });

  it("routes only the selected local isolated profile into the bounded scan", async () => {
    vi.stubEnv("XDG_DATA_HOME", "/fixture/xdg");
    const store = preferences();
    await setExternalUsageEnabled(store, true, async () => true);
    await getExternalUsageSummary(store, "30d", false, true, "/owned/profile");
    expect(resolveOpenCodeUsageRoots).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "/fixture/xdg",
      "/owned/profile",
    );
    expect(readOpenCodeUsageBatch).toHaveBeenCalledWith(
      ["/owned/profile/data/opencode"],
      "30d",
      expect.any(Number),
      null,
      expect.any(Function),
    );
  });
});
