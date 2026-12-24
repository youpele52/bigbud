import type { ServerProvider } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  getComposerProviderFallback,
  getVisibleComposerProviders,
  isComposerProviderVisible,
} from "./composerVisibility.models";

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    provider: "codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", type: "chatgpt" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    ...overrides,
  } as ServerProvider;
}

describe("composer provider visibility", () => {
  it("keeps providers visible unless they are explicitly hidden", () => {
    expect(isComposerProviderVisible("codex", [])).toBe(true);
    expect(isComposerProviderVisible("codex", ["codex"])).toBe(false);
    expect(getVisibleComposerProviders(["codex"])).not.toContain("codex");
  });

  it("falls back from hidden providers by ready, enabled, then descriptor order", () => {
    expect(
      getComposerProviderFallback(
        [
          provider({ provider: "claudeAgent", enabled: true, status: "warning" }),
          provider({ provider: "copilot", enabled: true, status: "ready" }),
        ],
        ["codex"],
      ),
    ).toBe("copilot");
    expect(
      getComposerProviderFallback(
        [provider({ provider: "claudeAgent", enabled: true, status: "warning" })],
        ["codex"],
      ),
    ).toBe("claudeAgent");
    expect(getComposerProviderFallback([], ["codex"])).toBe("antigravity");
  });

  it("prefers the most recently used loaded provider, then signed-in providers", () => {
    const loaded = [
      provider({ provider: "claudeAgent", auth: { status: "unauthenticated" } }),
      provider({ provider: "codex", auth: { status: "authenticated", type: "chatgpt" } }),
      provider({ provider: "copilot", auth: { status: "unknown" } }),
    ];
    const recent = [
      { provider: "codex" as const, lastUsedAt: "2026-12-01T00:00:00.000Z" },
      { provider: "copilot" as const, lastUsedAt: "2026-12-20T00:00:00.000Z" },
      { provider: "copilot" as const, lastUsedAt: "not a date" },
    ];
    expect(getComposerProviderFallback(loaded, [], recent)).toBe("copilot");
    // No recent use: a signed-in provider beats descriptor order.
    expect(getComposerProviderFallback(loaded, [])).toBe("codex");
  });

  it("uses a loaded provider before a recently used one that is still loading", () => {
    expect(
      getComposerProviderFallback(
        [
          provider({ provider: "claudeAgent", status: "warning", initialProbeComplete: false }),
          provider({ provider: "cursor", auth: { status: "unknown" } }),
        ],
        [],
        [{ provider: "claudeAgent", lastUsedAt: "2026-12-20T00:00:00.000Z" }],
      ),
    ).toBe("cursor");
  });

  it("never picks hidden, disabled or consent-gated providers automatically", () => {
    const recent = [{ provider: "opencodeV2" as const, lastUsedAt: "2026-12-20T00:00:00.000Z" }];
    expect(
      getComposerProviderFallback(
        [
          provider({ provider: "opencodeV2" }),
          provider({ provider: "claudeAgent", enabled: false }),
          provider({ provider: "codex", auth: { status: "unknown" } }),
          provider({ provider: "copilot" }),
        ],
        ["copilot"],
        recent,
      ),
    ).toBe("codex");
  });

  it("falls back to the first provider alphabetically when nothing has loaded", () => {
    expect(getComposerProviderFallback([], [])).toBe("antigravity");
    expect(getComposerProviderFallback([], ["antigravity"])).toBe("claudeAgent");
  });

  it("has no fallback when every provider is hidden", () => {
    expect(getComposerProviderFallback([], getVisibleComposerProviders([]))).toBeNull();
  });
});
