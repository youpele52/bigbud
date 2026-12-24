import { describe, expect, it } from "vitest";

import {
  cuaDriverPermittedOperation,
  cuaDriverReasonCode,
  cuaDriverRuntimeId,
  cuaDriverSelectionRevision,
  isForwardRelease,
  type CuaDriverSelectionFacts,
} from "./cuaDriver.selection";

const healthy: CuaDriverSelectionFacts = {
  platformSupported: true,
  source: "managed",
  binaryPath: "/v/0.38.0/bin/cua-driver",
  version: "0.38.0",
  policySha256: "v1",
  target: "0.38.0",
  validated: true,
  policyMismatch: false,
  daemonState: "ready",
  daemonRepairRequired: false,
  daemonRetired: false,
  rollbackAvailable: true,
  hostBundleId: "ai.bigbud.desktop",
  incarnation: "1.100",
};
const facts = (overrides: Partial<CuaDriverSelectionFacts>) => ({ ...healthy, ...overrides });

describe("Cua Driver selection facts", () => {
  it("compares releases numerically", () => {
    expect(isForwardRelease("0.9.1", "0.38.0")).toBe(true);
    expect(isForwardRelease("0.38.0", "0.38.0")).toBe(false);
    expect(isForwardRelease("0.76.3", "0.38.0")).toBe(false);
  });

  it.each<[Partial<CuaDriverSelectionFacts>, string, string]>([
    [{}, "ready", "none"],
    [{ platformSupported: false }, "unsupported-platform", "none"],
    [{ source: "missing", binaryPath: null, version: null }, "missing", "install"],
    [{ daemonRetired: true }, "retired", "repair"],
    [{ validated: false }, "incompatible", "repair"],
    [{ validated: false, policyMismatch: true }, "policy-mismatch", "repair"],
    [{ source: "bundled", validated: false }, "bundled-damaged", "none"],
    [{ source: "system" }, "system-runtime", "none"],
    [{ daemonState: "restarting" }, "starting", "none"],
    [{ daemonState: "stopped" }, "daemon-stopped", "repair"],
    [{ daemonState: "degraded" }, "access-needed", "none"],
    [{ version: "0.9.1" }, "outdated", "update"],
    [{ version: "0.9.1", rollbackAvailable: false }, "outdated", "none"],
    [{ version: "0.76.3" }, "ready", "none"],
    [{ version: null, validated: false }, "incompatible", "none"],
  ])("classifies %j as %s / %s", (overrides, reason, operation) => {
    expect(cuaDriverReasonCode(facts(overrides))).toBe(reason);
    expect(cuaDriverPermittedOperation(facts(overrides))).toBe(operation);
  });

  it("rotates the selection revision on any relevant change", () => {
    const base = cuaDriverSelectionRevision(healthy);
    expect(cuaDriverSelectionRevision(healthy)).toBe(base);
    for (const change of [
      { binaryPath: "/v/other" },
      { policySha256: "v2" },
      { version: "0.9.1" },
      { rollbackAvailable: false, version: "0.9.1" },
      { source: "missing" as const },
    ]) {
      expect(cuaDriverSelectionRevision(facts(change))).not.toBe(base);
    }
  });

  it("gives a live identity that rotates on respawn and vanishes when not running", () => {
    const id = cuaDriverRuntimeId(healthy);
    expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(cuaDriverRuntimeId(facts({ incarnation: "2.100" }))).not.toBe(id);
    expect(cuaDriverRuntimeId(facts({ hostBundleId: "other" }))).not.toBe(id);
    expect(cuaDriverRuntimeId(facts({ daemonState: "restarting" }))).toBeNull();
    expect(cuaDriverRuntimeId(facts({ daemonRetired: true }))).toBeNull();
  });
});
