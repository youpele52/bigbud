import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { DEFAULT_SERVER_SETTINGS, ServerSettings } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";
import { AntigravityModelSelection, ModelSelection } from "../orchestration/orchestration.provider";
import { TERMINAL_ONLY_AGENT_KINDS } from "../constants/terminal.constant";

describe("Antigravity settings", () => {
  it("defaults disabled with the agy binary and no custom models", () => {
    expect(DEFAULT_SERVER_SETTINGS.providers.antigravity).toEqual({
      enabled: false,
      binaryPath: "agy",
    });
  });

  it("decodes sparse and older settings without an antigravity entry", () => {
    const sparse = Schema.decodeUnknownSync(ServerSettings)({});
    expect(sparse.providers.antigravity).toEqual({ enabled: false, binaryPath: "agy" });
    const older = Schema.decodeUnknownSync(ServerSettings)({
      providers: { devin: { enabled: true } },
    });
    expect(older.providers.antigravity.enabled).toBe(false);
    const blankPath = Schema.decodeUnknownSync(ServerSettings)({
      providers: { antigravity: { enabled: true, binaryPath: "  " } },
    });
    expect(blankPath.providers.antigravity).toEqual({ enabled: true, binaryPath: "agy" });
  });

  it("decodes provider and model selection patches", () => {
    const patch = Schema.decodeUnknownSync(ServerSettingsPatch)({
      providers: { antigravity: { enabled: true, binaryPath: "/opt/agy" } },
      textGenerationModelSelection: {
        provider: "antigravity",
        model: "default",
        options: { reasoning: "high" },
      },
    });
    expect(patch.providers?.antigravity).toEqual({ enabled: true, binaryPath: "/opt/agy" });
    expect(patch.textGenerationModelSelection).toEqual({
      provider: "antigravity",
      model: "default",
      options: { reasoning: "high" },
    });
  });

  it("round-trips an Antigravity model selection", () => {
    const input = { provider: "antigravity", model: "gemini-3-pro", options: { reasoning: "low" } };
    const decoded = Schema.decodeUnknownSync(ModelSelection)(input);
    expect(decoded).toEqual(input);
    expect(
      Schema.encodeSync(AntigravityModelSelection)(decoded as AntigravityModelSelection),
    ).toEqual(input);
  });

  it("is a provider, not a terminal-only agent kind", () => {
    expect(TERMINAL_ONLY_AGENT_KINDS).not.toContain("antigravity");
  });
});
