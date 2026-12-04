import { describe, expect, it } from "vitest";

import { parseBackendDrainRequest } from "./backendDrain.protocol.ts";

const base = {
  v: 1,
  token: "a".repeat(64),
  method: "drain",
  artifactId: "bigbud-server@0.5.0",
  consent: "ui",
  waitMs: 5_000,
} as const;

describe("backend drain request trigger", () => {
  it("keeps a request without a trigger valid and unlabelled (the CLI and older clients)", () => {
    const parsed = parseBackendDrainRequest(base);
    expect(parsed).toEqual(base);
    expect(Object.hasOwn(parsed, "trigger")).toBe(false);
  });

  it.each(["cli-for-upgrade", "desktop-updater"] as const)("accepts the %s trigger", (trigger) => {
    expect(parseBackendDrainRequest({ ...base, trigger })).toEqual({ ...base, trigger });
  });

  it.each(["installer", "updater", "", 1, null])("refuses an unknown trigger %j", (trigger) => {
    expect(parseBackendDrainRequest({ ...base, trigger })).toEqual({
      error: "Request fields are invalid.",
    });
  });

  it("still refuses unrelated extra fields", () => {
    expect(parseBackendDrainRequest({ ...base, extra: true })).toEqual({
      error: "Request contains unsupported fields.",
    });
  });
});
