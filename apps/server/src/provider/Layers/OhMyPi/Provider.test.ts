import { describe, expect, it, vi } from "vitest";
import { providerDefaultModes, selectionFromLegacy } from "@bigbud/shared/providerModes";
import { seedProviderModeGroups } from "../../providerModeGroups.ts";
import { checkOhMyPi, decodeOhMyPiDiscovery } from "./Provider.ts";

const settings = { enabled: true, binaryPath: "omp", customModels: ["local"] };
const probe = async () => ({ models: [], slashCommands: [] });
const signal = new AbortController().signal;
const discovered = () =>
  decodeOhMyPiDiscovery(
    {
      models: [
        {
          id: "shared",
          provider: "one",
          name: "Model A",
          reasoning: true,
          apiKey: "not-for-display",
        },
        { id: "shared", provider: "two", reasoning: false },
      ],
    },
    { commands: [{ name: "plan" }, { name: "plan" }, { name: "share" }, { name: "loop" }] },
  );

describe("oh-my-pi discovery", () => {
  it("uses only native, non-autonomous efforts and respects off suppression", async () => {
    const models = [
      {
        efforts: ["max", "xhigh", "persistent", "unknown"],
        requiresEffort: true,
        defaultLevel: "max",
      },
      { efforts: ["low"], requiresEffort: true, suppressWhenOff: true },
      { efforts: ["high"] },
      {},
    ].map((thinking, i) => ({
      provider: "one",
      id: String(i),
      reasoning: true,
      thinkingLevelMap: { high: null },
      thinking,
    }));
    const result = await checkOhMyPi({ ...settings, customModels: [] }, signal, {
      version: async () => "19.8.9",
      probe: async () => decodeOhMyPiDiscovery({ models }, { commands: [] }),
    });
    expect(
      result.models.map((m) => m.capabilities?.reasoningEffortLevels.map((l) => l.value)),
    ).toEqual([["xhigh", "max"], ["off", "low"], ["off", "high"], []]);
    expect(result.models[0]?.capabilities?.reasoningEffortLevels[1]?.isDefault).toBe(true);
  });
  it("does not run a disabled executable", async () => {
    const version = vi.fn(async () => "19.9.0");
    const result = await checkOhMyPi({ ...settings, enabled: false }, signal, {
      version,
      probe: async () => discovered(),
    });
    expect(version).not.toHaveBeenCalled();
    expect(result.status).toBe("disabled");
  });
  it("keeps upstream model identities distinct and filters unowned commands", async () => {
    const result = await checkOhMyPi(settings, signal, {
      version: async () => "19.9.0",
      probe: async () => discovered(),
    });
    expect(result).toMatchObject({
      provider: "ohMyPi",
      installed: true,
      version: "19.9.0",
      status: "ready",
      supportsSteer: true,
    });
    expect(result.models.map((m) => [m.slug, m.subProviderID])).toEqual([
      ["shared", "one"],
      ["shared", "two"],
      ["local", undefined],
    ]);
    expect(result.slashCommands.map((c) => c.name)).toEqual(["plan"]);
    expect(JSON.stringify(result)).not.toContain("not-for-display");
  });
  it("keeps the qualified 19.8.9 catalog available with a trust advisory", async () => {
    const result = await checkOhMyPi(settings, signal, {
      version: async () => "19.8.9",
      probe: async () => discovered(),
    });
    expect(result).toMatchObject({
      installed: true,
      status: "warning",
      modelDiscovery: { status: "live" },
      message: expect.stringContaining("trusted projects"),
    });
    expect(result.models.filter((model) => !model.isCustom)).toHaveLength(2);
  });
  it.each(["15.6.0", "19.8.8", "19.9.0-beta.1"])(
    "does not start unsupported %s",
    async (version) => {
      const run = vi.fn(probe);
      const status = await checkOhMyPi(settings, signal, {
        version: async () => version,
        probe: run,
      });
      expect(status).toMatchObject({
        installed: true,
        status: "error",
        version,
        message: expect.stringContaining("stable version 19.8.9 or later"),
      });
      expect(run).not.toHaveBeenCalled();
    },
  );
  it("never presents a version-only success or leaks CLI errors", async () => {
    const result = await checkOhMyPi(settings, signal, {
      version: async () => "19.9.0",
      probe: async () => {
        throw new Error("secret-bearing protocol detail");
      },
    });
    expect(result).toMatchObject({ installed: true, status: "error", version: "19.9.0" });
    expect(result.message).not.toContain("secret-bearing");
  });
  it("distinguishes a missing executable from an empty catalog", async () => {
    const missing = await checkOhMyPi(settings, signal, {
      version: async () => {
        throw new Error("spawn ENOENT");
      },
      probe,
    });
    expect(missing.installed).toBe(false);
    const empty = await checkOhMyPi(settings, signal, { version: async () => "19.9.0", probe });
    expect(empty).toMatchObject({
      installed: true,
      status: "warning",
      modelDiscovery: { status: "empty" },
    });
  });
  it("uses native startup only by default, not for explicit inherited levels", () => {
    const groups = seedProviderModeGroups("ohMyPi");
    const defaults = providerDefaultModes({
      provider: "ohMyPi",
      groups,
      defaultAccess: "approval-required",
    });
    expect(defaults).toMatchObject({
      runtimeMode: "full-access",
      selection: { permissions: { option: "native" } },
    });
    expect(selectionFromLegacy(groups, "approval-required", "plan")).toMatchObject({
      mode: { option: "plan" },
      permissions: { option: "always-ask" },
    });
    expect(selectionFromLegacy(groups, "full-access", "default")).toMatchObject({
      permissions: { option: "yolo" },
    });
  });
});
