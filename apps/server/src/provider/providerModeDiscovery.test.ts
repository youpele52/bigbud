import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cacheProviderModes } from "./providerModeCache.ts";
import { codexListings, discoveredModeGroups } from "./providerModeDiscovery.ts";
import { buildServerProvider } from "./providerSnapshot.ts";
import { primaryAgentListings } from "./Layers/OpencodeV2/Runtime.agents.ts";
import { selectionWithinCeiling } from "@bigbud/shared/providerModes";

const profiles = {
  data: [
    { id: ":workspace", allowed: true },
    { id: ":danger-full-access", allowed: false },
    { id: "custom", allowed: true },
  ],
};
describe("provider mode discovery", () => {
  it("keeps independent seeds on malformed list responses and honors disallowed profiles", () => {
    const [mode, permissions] = discoveredModeGroups("codex", codexListings({}, profiles));
    expect(mode?.source).toBe("seed");
    expect(permissions?.source).toBe("live");
    expect(permissions?.options[1]).toMatchObject({ available: false, id: ":danger-full-access" });
    expect(permissions?.options[2]).toMatchObject({
      available: false,
      grantsAccess: "approval-required",
      requiresAccess: "full-access",
    });
  });
  it("does not qualify additional Muse profiles based on live availability", () => {
    const permissions = discoveredModeGroups("muse", {
      permissions: [
        { id: ":unrestricted", allowed: true },
        { id: ":ask-me", label: "Ask now" },
      ],
    })[0];
    expect(permissions?.options[0]?.available).toBe(false);
    expect(permissions?.options[1]?.label).toBe("Ask now");
  });
  it("keeps ACP names and treats new ids conservatively", () => {
    const mode = discoveredModeGroups("cursor", {
      mode: [{ id: "custom", label: "Custom", current: true }],
    })[0];
    expect(mode?.options[0]).toMatchObject({
      id: "custom",
      label: "Custom",
      requiresAccess: "full-access",
    });
  });
  it("filters hidden and subagent-only entries, with a ceiling for custom primary agents", () => {
    const agent = primaryAgentListings(
      ["build", "custom", "internal", "child"].map((id) => ({
        id,
        name: id,
        hidden: id === "internal",
        mode: id === "child" ? "subagent" : "primary",
      })),
    );
    const groups = discoveredModeGroups("opencodeV2", { agent });
    expect(groups.map((group) => group.label)).toEqual(["Mode", "Permissions"]);
    expect(groups[0]?.options.map((o) => o.id)).toEqual(["build", "custom"]);
    expect(
      selectionWithinCeiling(
        groups,
        { agent: { option: "custom" }, access: { option: "approval-required" } },
        "approval-required",
      ),
    ).toBe(false);
  });
  it("reconstructs cached classifications only for matching settings and version", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mode-cache-"));
    try {
      const snapshot = buildServerProvider({
        provider: "codex",
        enabled: true,
        checkedAt: new Date().toISOString(),
        models: [],
        probe: {
          version: "0.177.4",
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        },
      });
      await cacheProviderModes(
        dir,
        {},
        {
          ...snapshot,
          modeGroups: discoveredModeGroups("codex", codexListings(undefined, profiles)),
        },
      );
      const cached = await cacheProviderModes(dir, {}, snapshot);
      expect(cached.modeGroups?.[1]?.source).toBe("cache");
      expect(cached.modeGroups?.[1]?.options[1]?.available).toBe(false);
      expect(await cacheProviderModes(dir, { binaryPath: "different" }, snapshot)).toBe(snapshot);
      expect(
        (await cacheProviderModes(dir, {}, { ...snapshot, version: "0.164.0" })).modeGroups?.[1]
          ?.source,
      ).toBe("seed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
