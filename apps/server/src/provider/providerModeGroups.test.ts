import { PROVIDER_KINDS, type ProviderKind, type RuntimeMode } from "@bigbud/contracts";
import { ServerProviderModeGroups } from "@bigbud/contracts/server/server.providerModes.ts";
import {
  deriveProviderModes,
  providerListsRuntimeMode,
  selectionFromLegacy,
} from "@bigbud/shared/providerModes";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { MUSE_SUPPORTED_RUNTIME_MODES } from "./Layers/Muse/Provider.permissions.ts";
import { PROVIDER_MODE_SEEDS, seedProviderModeGroups } from "./providerModeGroups.ts";
import { buildServerProvider } from "./providerSnapshot.ts";

const snapshot = (provider: ProviderKind) =>
  buildServerProvider({
    provider,
    enabled: true,
    checkedAt: "2026-12-21T10:00:00.000Z",
    models: [],
    probe: { installed: true, version: "1.0.0", status: "ready", auth: { status: "unknown" } },
  });

describe("provider mode seeds", () => {
  it("publishes schema-valid seed groups in every built snapshot", () => {
    for (const provider of PROVIDER_KINDS) {
      const groups = snapshot(provider).modeGroups;
      expect(groups, provider).toBeDefined();
      expect(() => Schema.decodeUnknownSync(ServerProviderModeGroups)(groups)).not.toThrow();
    }
  });

  it("names permission lists Permissions and keeps Mode for how the agent works", () => {
    const headings: Record<ProviderKind, ReadonlyArray<string>> = {
      antigravity: ["Mode", "Permissions"],
      // One published group; `separatePlan` makes clients show it as Mode + Permissions.
      claudeAgent: ["Permissions"],
      cliProxy: ["Permissions"],
      codex: ["Mode", "Permissions"],
      copilot: ["Mode", "Permissions"],
      cursor: ["Mode", "Permissions"],
      devin: ["Mode", "Permissions"],
      muse: ["Permissions"],
      ohMyPi: ["Mode", "Permissions"],
      opencode: ["Permissions"],
      // A live agent list adds Mode (`providerModeDiscovery.test.ts`).
      opencodeV2: ["Permissions"],
      pi: ["Permissions"],
    };
    for (const provider of PROVIDER_KINDS) {
      const groups = seedProviderModeGroups(provider);
      expect(
        groups.map((group) => group.label),
        provider,
      ).toEqual(headings[provider]);
      expect(
        groups.filter((group) => group.separatePlan).map((group) => group.id),
        provider,
      ).toEqual(provider === "claudeAgent" || provider === "cliProxy" ? ["mode"] : []);
    }
  });

  it("round-trips every legacy combination the provider lists", () => {
    for (const provider of PROVIDER_KINDS) {
      const groups = seedProviderModeGroups(provider);
      const seed = PROVIDER_MODE_SEEDS[provider];
      for (const runtimeMode of seed.accessLevels) {
        expect(providerListsRuntimeMode(groups, runtimeMode), provider).toBe(true);
        const selection = selectionFromLegacy(groups, runtimeMode, "default");
        expect(deriveProviderModes(groups, selection!), provider).toEqual({
          runtimeMode,
          interactionMode: "default",
        });
        if (seed.plan !== "native") continue;
        const planSelection = selectionFromLegacy(groups, runtimeMode, "plan");
        expect(deriveProviderModes(groups, planSelection!), provider).toEqual({
          runtimeMode,
          interactionMode: "plan",
        });
      }
    }
  });

  it("never maps an unlisted legacy level to a more permissive option", () => {
    const rank: Record<RuntimeMode, number> = {
      "approval-required": 0,
      "auto-accept-edits": 1,
      "full-access": 2,
    };
    for (const provider of PROVIDER_KINDS) {
      const groups = seedProviderModeGroups(provider);
      for (const runtimeMode of Object.keys(rank) as Array<RuntimeMode>) {
        const selection = selectionFromLegacy(groups, runtimeMode, "default");
        if (!selection) continue;
        const derived = deriveProviderModes(groups, selection).runtimeMode;
        expect(rank[derived], `${provider} ${runtimeMode}`).toBeLessThanOrEqual(rank[runtimeMode]);
      }
    }
  });

  it("matches the adapters' current behaviour", () => {
    const levels = (provider: ProviderKind) =>
      seedProviderModeGroups(provider)
        .find((group) => group.carriesAccess)
        ?.options.map((option) => option.id);
    // Muse publishes its native profiles; only the qualified level is available.
    expect(levels("muse")).toEqual([":read-only", ":ask-me", ":auto-review", ":unrestricted"]);
    expect(
      seedProviderModeGroups("muse")[0]!
        .options.filter((option) => option.available !== false)
        .map((option) => option.grantsAccess),
    ).toEqual([...MUSE_SUPPORTED_RUNTIME_MODES]);
    expect(levels("codex")).toEqual([":read-only", ":workspace", ":danger-full-access"]);
    expect(levels("copilot")).toEqual(["approval-required", "full-access"]);
    expect(levels("pi")).toEqual(["approval-required", "full-access"]);
    expect(levels("cursor")).toEqual(["agent", "plan", "ask"]);
    expect(seedProviderModeGroups("cursor")[1]?.options.map((row) => row.id)).toEqual([
      "ask",
      "full-access",
    ]);
    // Copilot treats Auto-accept edits exactly like Supervised.
    expect(
      selectionFromLegacy(seedProviderModeGroups("copilot"), "auto-accept-edits", "default"),
    ).toEqual({ mode: { option: "interactive" }, access: { option: "approval-required" } });
    // Muse and OpenCode reject plan; Pi ignores it; Copilot runs its native plan mode.
    expect(
      selectionFromLegacy(seedProviderModeGroups("muse"), "auto-accept-edits", "plan"),
    ).toBeUndefined();
    expect(
      selectionFromLegacy(seedProviderModeGroups("opencodeV2"), "full-access", "plan"),
    ).toBeUndefined();
    expect(
      deriveProviderModes(
        seedProviderModeGroups("pi"),
        selectionFromLegacy(seedProviderModeGroups("pi"), "full-access", "plan")!,
      ).interactionMode,
    ).toBe("default");
    const withMode = PROVIDER_KINDS.filter((provider) =>
      seedProviderModeGroups(provider).some((group) =>
        group.options.some((option) => option.interaction === "plan"),
      ),
    );
    expect(withMode.toSorted()).toEqual(
      [
        "antigravity",
        "claudeAgent",
        "cliProxy",
        "codex",
        "copilot",
        "cursor",
        "ohMyPi",
        "devin",
      ].toSorted(),
    );
  });
});
