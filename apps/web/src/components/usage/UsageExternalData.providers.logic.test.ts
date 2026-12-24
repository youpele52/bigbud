import { describe, expect, it } from "vitest";
import type { ServerProvider } from "@bigbud/contracts/server/server.providers.ts";
import {
  hasIncompleteExternalCoverage,
  mergeInstalledExternalProviders,
} from "./UsageExternalData.providers.logic";

function provider(
  kind: ServerProvider["provider"],
  installed: boolean,
  enabled: boolean,
): ServerProvider {
  return {
    provider: kind,
    installed,
    enabled,
    version: null,
    status: "disabled",
    auth: { status: "unknown" },
    checkedAt: "2026-12-01T10:00:00Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

describe("mergeInstalledExternalProviders", () => {
  it("includes installed disabled providers without fabricating usage records", () => {
    const result = mergeInstalledExternalProviders(
      [],
      [
        provider("devin", true, false),
        provider("copilot", true, false),
        provider("cursor", true, false),
        provider("muse", true, false),
        provider("cliProxy", true, false),
        provider("cursor", false, false),
      ],
    );
    expect(result).toHaveLength(5);
    expect(new Set(result.map(({ provider: name }) => name)).size).toBe(result.length);
    expect(
      result.map(({ provider: name, status, responseCount }) => [name, status, responseCount]),
    ).toEqual([
      ["devin", "unsupported", null],
      ["copilot", "no-data", null],
      ["cursor", "no-data", null],
      ["muse", "no-data", null],
      ["cliProxy", "unsupported", null],
    ]);
    expect(result.find(({ provider: name }) => name === "devin")?.detail).toContain(
      "ACUs are not tokens",
    );
    expect(hasIncompleteExternalCoverage([], [provider("devin", true, false)])).toBe(true);
  });

  it("lists installed Antigravity as unsupported without reading usage", () => {
    const [summary] = mergeInstalledExternalProviders([], [provider("antigravity", true, true)]);
    expect(summary).toEqual({
      provider: "antigravity",
      status: "unsupported",
      responseCount: null,
      detail: "Antigravity usage is not read by bigbud.",
    });
  });

  it("keeps supported source coverage and marks undetected local logs as empty", () => {
    const result = mergeInstalledExternalProviders(
      [
        {
          provider: "claude",
          status: "available",
          responseCount: 1,
          detail: "Local source",
        },
        {
          provider: "codex",
          status: "not-detected",
          responseCount: null,
          detail: "Local source not detected.",
        },
      ],
      [provider("claudeAgent", true, false), provider("codex", true, false)],
    );
    expect(result.find(({ provider: name }) => name === "claude")).toMatchObject({
      status: "available",
      responseCount: 1,
    });
    expect(result.find(({ provider: name }) => name === "codex")).toMatchObject({
      status: "no-data",
      responseCount: null,
    });
    expect(hasIncompleteExternalCoverage(result, [])).toBe(true);
  });
});
