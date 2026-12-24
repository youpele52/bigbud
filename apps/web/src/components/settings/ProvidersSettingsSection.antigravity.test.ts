import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { describe, expect, it } from "vitest";
import { ANTIGRAVITY_SIGN_IN_INSTRUCTION } from "../chat/provider/antigravityProviderCopy";
import { PROVIDER_DESCRIPTOR_BY_KIND } from "../chat/provider/providerDescriptors";
import { buildProviderCards } from "./ProvidersSettingsSection.logic";

const snapshot: ServerProvider = {
  provider: "antigravity",
  enabled: true,
  installed: true,
  version: "1.6.1",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-12-21T00:00:00.000Z",
  initialProbeComplete: true,
  message: "Antigravity is not signed in.",
  models: [],
  slashCommands: [],
  skills: [],
};

const card = (serverProviders: ReadonlyArray<ServerProvider>) =>
  buildProviderCards({ serverProviders, settings: DEFAULT_UNIFIED_SETTINGS }).find(
    (candidate) => candidate.provider === "antigravity",
  )!;

describe("Antigravity provider card", () => {
  it("is listed, disabled by default, with the live catalog and no custom models", () => {
    const value = card([]);
    expect(value.title).toBe("Antigravity");
    expect(value.providerConfig.enabled).toBe(false);
    expect(value.binaryPathValue).toBe("agy");
    expect(value.supportsCustomModels).toBe(false);
    expect(value.setupUrl).toBe("https://antigravity.google/docs/install/");
    expect(value.binaryDescription).toContain("private bigbud profile");
    expect(value.binaryDescription).toContain("providers/antigravity/default");
    expect(value.binaryDescription).toContain("quit bigbud and delete that profile folder");
    expect(PROVIDER_DESCRIPTOR_BY_KIND.antigravity.catalogAuthoritative).toBe(true);
  });

  it("shows the sign-in instruction when signed out", () => {
    expect(card([snapshot]).summary).toEqual({
      headline: "Not authenticated",
      detail: ANTIGRAVITY_SIGN_IN_INSTRUCTION,
    });
    expect(ANTIGRAVITY_SIGN_IN_INSTRUCTION).toContain("agy login");
  });

  it("keeps the server install message when agy is missing", () => {
    const value = card([
      { ...snapshot, installed: false, message: "Install the Antigravity CLI (agy)." },
    ]);
    expect(value.summary).toEqual({
      headline: "Not found",
      detail: "Install the Antigravity CLI (agy).",
    });
  });
});
