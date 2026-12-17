import type { ServerProvider } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  createMaintenanceRepairModelSelection,
  getMaintenanceRepairModelOptions,
} from "./maintenance.modelSelection";

function claudeProvider(overrides: Record<string, unknown> = {}): ServerProvider {
  return {
    provider: "claudeAgent",
    installed: true,
    version: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    enabled: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [
      { slug: "sonnet", name: "Sonnet", isCustom: false, capabilities: null },
      { slug: "custom", name: "Custom", isCustom: true, capabilities: null },
      {
        slug: "setup",
        name: "Needs setup",
        isCustom: false,
        capabilities: null,
        availability: "requires-setup",
      },
    ],
    ...overrides,
  };
}

describe("maintenance repair model selection", () => {
  it("offers only enabled, ready, authenticated, catalog-backed Claude models", () => {
    expect(getMaintenanceRepairModelOptions([claudeProvider()])).toEqual([
      { slug: "sonnet", name: "Sonnet" },
    ]);
  });

  it.each([{ enabled: false }, { status: "warning" }, { auth: { status: "unknown" } }])(
    "offers no models when provider qualification is missing: %o",
    (override) => {
      expect(getMaintenanceRepairModelOptions([claudeProvider(override)])).toEqual([]);
    },
  );

  it("preserves the selected supported provider model without substituting a default", () => {
    expect(createMaintenanceRepairModelSelection("sonnet")).toEqual({
      provider: "claudeAgent",
      model: "sonnet",
    });
  });
});
