import type { ServerProvider } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { buildServerProvider } from "../provider/providerSnapshot.ts";
import {
  inheritedProviderModeSelection,
  resolveProviderModeSelection,
} from "./providerModeCommand.ts";

const providers: ReadonlyArray<ServerProvider> = [
  buildServerProvider({
    provider: "codex",
    enabled: true,
    checkedAt: "2026-12-21T10:00:00.000Z",
    models: [],
    probe: { installed: true, version: "1.0.0", status: "ready", auth: { status: "unknown" } },
  }),
];

describe("resolveProviderModeSelection", () => {
  it("derives the legacy values from a valid selection", () => {
    const resolved = resolveProviderModeSelection({
      provider: "codex",
      providers,
      selection: { permissions: { option: ":workspace" }, mode: { option: "plan" } },
    });
    expect(resolved).toEqual({
      ok: true,
      selection: { mode: { option: "plan" }, permissions: { option: ":workspace" } },
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
    });
  });

  it("rejects unknown groups and options with a readable reason", () => {
    const resolved = resolveProviderModeSelection({
      provider: "codex",
      providers,
      selection: { permissions: { option: "root" }, bogus: { option: "x" } },
    });
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.message).toContain('unknown option "root"');
    expect(resolved.message).toContain('unknown mode group "bogus"');
  });

  it("rejects a provider without published groups", () => {
    expect(
      resolveProviderModeSelection({ provider: "claudeAgent", providers, selection: {} }).ok,
    ).toBe(false);
  });
});

describe("inherited selections", () => {
  const source = {
    provider: "codex",
    providerModeSelection: { permissions: { option: ":danger-full-access" } },
    runtimeMode: "full-access",
    interactionMode: "default",
  };

  it("copies the selection only onto the same provider with the same legacy values", () => {
    expect(
      inheritedProviderModeSelection({
        source,
        target: { provider: "codex", runtimeMode: "full-access", interactionMode: "default" },
      }),
    ).toEqual(source.providerModeSelection);
    expect(
      inheritedProviderModeSelection({
        source,
        target: { provider: "cursor", runtimeMode: "full-access", interactionMode: "default" },
      }),
    ).toBeNull();
    expect(
      inheritedProviderModeSelection({
        source,
        target: { provider: "codex", runtimeMode: "approval-required", interactionMode: "default" },
      }),
    ).toBeNull();
  });
});
