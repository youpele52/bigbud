import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER_SETTINGS, ServerSettings } from "./settings";
import { ServerSettingsPatch } from "./settings.serverPatch";

describe("terminal command suggestion settings", () => {
  it("turns history suggestions on, AI off and lets the shell's own suggestions win", () => {
    expect(DEFAULT_SERVER_SETTINGS.terminalCommandHistorySuggestions).toBe(true);
    expect(DEFAULT_SERVER_SETTINGS.terminalCommandAiSuggestions).toBe(false);
    expect(DEFAULT_SERVER_SETTINGS.terminalCommandSuggestionsWithShellSuggestions).toBe("shell");
    const decoded = Schema.decodeUnknownSync(ServerSettings)({
      terminalCommandHistorySuggestions: false,
      terminalCommandAiSuggestions: true,
      terminalCommandSuggestionsWithShellSuggestions: "fill-gaps",
    });
    expect(decoded.terminalCommandHistorySuggestions).toBe(false);
    expect(decoded.terminalCommandAiSuggestions).toBe(true);
    expect(decoded.terminalCommandSuggestionsWithShellSuggestions).toBe("fill-gaps");
  });

  it("keeps the other terminal server settings after grouping them", () => {
    expect(DEFAULT_SERVER_SETTINGS.terminalsKeepRunningAfterQuit).toBe(false);
    expect(DEFAULT_SERVER_SETTINGS.terminalHelperTargets).toEqual([]);
  });

  it("patches each field and rejects unknown values", () => {
    const decode = Schema.decodeUnknownSync(ServerSettingsPatch);
    expect(decode({})).toEqual({});
    expect(
      decode({
        terminalCommandHistorySuggestions: false,
        terminalCommandAiSuggestions: true,
        terminalCommandSuggestionsWithShellSuggestions: "shell",
      }),
    ).toEqual({
      terminalCommandHistorySuggestions: false,
      terminalCommandAiSuggestions: true,
      terminalCommandSuggestionsWithShellSuggestions: "shell",
    });
    expect(() => decode({ terminalCommandSuggestionsWithShellSuggestions: "bigbud" })).toThrow();
    expect(() => decode({ terminalCommandAiSuggestions: "yes" })).toThrow();
  });
});
