import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { CopilotRuntimeInput, CopilotRuntimeJob, CopilotRuntimeState } from "./copilotRuntime";

describe("Copilot lifecycle contracts", () => {
  it("does not accept client release metadata or executable paths as installation authority", () => {
    expect(
      Schema.decodeUnknownSync(CopilotRuntimeInput)({
        action: "install",
        version: "malicious",
        url: "https://evil.example/runtime",
        path: "/external/copilot",
      }),
    ).toEqual({ action: "install" });
  });
  it("rejects implicit or unknown lifecycle actions", () => {
    for (const input of [{}, { action: "auto-install" }, { action: "delete-external" }])
      expect(() => Schema.decodeUnknownSync(CopilotRuntimeInput)(input)).toThrow();
  });
  it("keeps operation identity and phase explicit for reliable retry presentation", () => {
    const job = {
      id: "job",
      operation: "uninstall",
      phase: "error",
      version: "1.0.103",
      transferredBytes: 0,
      totalBytes: 0,
      error: "Stop sessions first",
    };
    expect(Schema.decodeUnknownSync(CopilotRuntimeJob)(job)).toEqual(job);
    expect(() =>
      Schema.decodeUnknownSync(CopilotRuntimeJob)({ ...job, phase: "unknown" }),
    ).toThrow();
  });
  it("decodes runtime states from servers that predate compatibility reporting", () => {
    const legacy = {
      available: true,
      source: "configured",
      path: "/external/copilot",
      version: "1.0.105",
      installedSizeBytes: null,
      managed: [],
      activeLeases: 0,
      onboarding: false,
      pinnedVersion: "1.0.105",
      job: null,
      error: null,
      diagnostic: null,
    };
    const decoded = Schema.decodeUnknownSync(CopilotRuntimeState)(legacy);
    expect(decoded).toEqual(legacy);
    expect(decoded.compatibility).toBeUndefined();
    expect(decoded.configuredFromEnvironment).toBeUndefined();
    expect(
      Schema.decodeUnknownSync(CopilotRuntimeState)({
        ...legacy,
        compatibility: "incompatible",
        configuredFromEnvironment: true,
      }),
    ).toMatchObject({ compatibility: "incompatible", configuredFromEnvironment: true });
    expect(() =>
      Schema.decodeUnknownSync(CopilotRuntimeState)({ ...legacy, compatibility: "maybe" }),
    ).toThrow();
  });
});
