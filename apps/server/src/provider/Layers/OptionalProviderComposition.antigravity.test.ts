import { describe, expect, it } from "vitest";

import type { OptionalProviderRegistration } from "../ProviderRegistration.ts";
import { ANTIGRAVITY_PROVIDER_CAPABILITIES } from "./Antigravity/Composition.ts";
import {
  appendAntigravityRegistration,
  appendMuseRegistration,
} from "./OptionalProviderComposition.ts";

function fakeRegistration(provider: string): OptionalProviderRegistration {
  return {
    provider: provider as OptionalProviderRegistration["provider"],
    providerService: {} as OptionalProviderRegistration["providerService"],
    adapterService: {} as OptionalProviderRegistration["adapterService"],
    capabilities: ANTIGRAVITY_PROVIDER_CAPABILITIES,
  };
}

describe("Antigravity optional composition", () => {
  it("coexists with CLIProxy, OpenCode v2 and Muse", () => {
    const existing = appendMuseRegistration(
      [fakeRegistration("cliProxy"), fakeRegistration("opencodeV2")],
      fakeRegistration("muse"),
    );
    const composed = appendAntigravityRegistration(existing, fakeRegistration("antigravity"));
    expect(composed.map((r) => r.provider)).toEqual([
      "cliProxy",
      "opencodeV2",
      "muse",
      "antigravity",
    ]);
    expect(existing).toHaveLength(3);
  });

  it("rejects a duplicate Antigravity registration", () => {
    expect(() =>
      appendAntigravityRegistration(
        [fakeRegistration("antigravity")],
        fakeRegistration("antigravity"),
      ),
    ).toThrow("already registered");
  });

  it("declares local-only MCP capabilities with persistent native history", () => {
    expect(ANTIGRAVITY_PROVIDER_CAPABILITIES).toEqual({
      supportsRemoteProviderRuntime: false,
      supportsLocalRuntimeRemoteWorkspace: false,
      toolInjectionMode: "mcp",
      needsBuiltinsDisabled: false,
      compactionBehavior: "unknown",
      tokenUsageSemantics: "unavailable",
      sessionHistorySemantics: "persistent",
    });
  });
});
