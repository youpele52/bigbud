import type { CursorSettings, ModelCapabilities } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { buildCursorProviderSnapshot, parseCursorAboutOutput } from "./Provider.about.ts";
import { cursorHostWarning } from "./Provider.ts";

const settings: CursorSettings = {
  enabled: true,
  binaryPath: "agent",
  apiEndpoint: "",
  customModels: [],
};

const capabilities: ModelCapabilities = {
  reasoningEffortLevels: [],
  supportsFastMode: false,
  supportsThinkingToggle: false,
  contextWindowOptions: [],
  promptInjectedEffortLevels: [],
};

describe("Cursor provider about snapshot", () => {
  it("keeps an otherwise successful old-version about probe eligible for discovery", () => {
    const parsed = parseCursorAboutOutput({
      stdout: JSON.stringify({ cliVersion: "2025.01.01", userEmail: "user@example.test" }),
      stderr: "",
      code: 0,
    });
    const snapshot = buildCursorProviderSnapshot({
      checkedAt: "2026-09-03T00:00:00.000Z",
      cursorSettings: settings,
      parsed,
      discoveredModels: [
        { slug: "cursor-fast", name: "Cursor Fast", isCustom: false, capabilities },
      ],
    });

    expect(snapshot.status).toBe("ready");
    expect(snapshot.models.map((model) => model.slug)).toEqual(["cursor-fast"]);
  });

  it("retains discovery failures as warnings without discarding about status", () => {
    const snapshot = buildCursorProviderSnapshot({
      checkedAt: "2026-09-03T00:00:00.000Z",
      cursorSettings: settings,
      parsed: {
        version: "2026.04.08",
        status: "ready",
        auth: { status: "authenticated" },
      },
      discoveryWarning: "Cursor ACP model discovery failed.",
    });

    expect(snapshot.status).toBe("warning");
    expect(snapshot.message).toBe("Cursor ACP model discovery failed.");
  });

  it("names Grok Build and its sign-in command for a signed-out Grok host", () => {
    const parsed = parseCursorAboutOutput({
      stdout: JSON.stringify({ cliVersion: "2.0.25", agentHost: null, userEmail: null }),
      stderr: "",
      code: 0,
    });
    expect(parsed).toMatchObject({
      version: "2.0.25",
      status: "error",
      auth: { status: "unauthenticated" },
      message: "Grok Build is not signed in. Run `grok login` and try again.",
    });
  });

  it("keeps the legacy sign-in command for the Cursor CLI", () => {
    const parsed = parseCursorAboutOutput({
      stdout: JSON.stringify({ cliVersion: "2026.11.22-e9042b2", userEmail: null }),
      stderr: "",
      code: 0,
    });
    expect(parsed.message).toBe(
      "The Cursor CLI is not signed in. Run `agent login` and try again.",
    );
  });

  it("labels a Grok Build subscription without the Cursor prefix", () => {
    const parsed = parseCursorAboutOutput({
      stdout: JSON.stringify({
        cliVersion: "2.0.25",
        subscriptionTier: "pro",
        userEmail: "user@example.test",
      }),
      stderr: "",
      code: 0,
    });
    expect(parsed.auth).toMatchObject({
      status: "authenticated",
      label: "Grok Build Pro Subscription",
    });
  });
});

describe("cursorHostWarning", () => {
  const withEndpoint = { ...settings, apiEndpoint: "https://cursor.example.test" };

  it("warns that Grok Build ignores the legacy endpoint setting", () => {
    expect(cursorHostWarning("grok-unified", withEndpoint, undefined)).toBe(
      "The API endpoint setting applies to the legacy Cursor CLI only; Grok Build ignores it.",
    );
    expect(cursorHostWarning("grok-unified", withEndpoint, "Discovery failed.")).toBe(
      "The API endpoint setting applies to the legacy Cursor CLI only; Grok Build ignores it. Discovery failed.",
    );
  });

  it("stays silent for the legacy CLI or an empty endpoint", () => {
    expect(cursorHostWarning("legacy-cursor", withEndpoint, undefined)).toBeUndefined();
    expect(cursorHostWarning("grok-unified", settings, undefined)).toBeUndefined();
  });
});
