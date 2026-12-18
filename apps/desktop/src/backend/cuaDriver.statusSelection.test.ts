import { CUA_DRIVER_VERSION } from "@bigbud/shared/cua-driver/release";
import { describe, expect, it } from "vitest";

import type { CuaDriverDaemonStatus } from "./cuaDriver.daemon.state";
import { cuaDriverSelectionFields } from "./cuaDriver.statusSelection";

const BINARY = "/base/versions/x/cua-driver";

function daemon(overrides: Partial<CuaDriverDaemonStatus> = {}): CuaDriverDaemonStatus {
  return {
    state: "ready",
    binaryPath: BINARY,
    lastError: null,
    healthSummary: "ok",
    repairRequired: false,
    retired: false,
    incarnation: "3.100",
    hostBundleId: "ai.bigbud.desktop.dev",
    ...overrides,
  };
}

function fields(
  overrides: Partial<Parameters<typeof cuaDriverSelectionFields>[0]> = {},
): ReturnType<typeof cuaDriverSelectionFields> {
  return cuaDriverSelectionFields({
    source: "managed",
    binaryPath: BINARY,
    version: CUA_DRIVER_VERSION,
    policySha256: "a".repeat(64),
    validated: true,
    policyMismatch: false,
    daemon: daemon(),
    ...overrides,
  });
}

describe("cuaDriverSelectionFields", () => {
  it("reports a ready, recovered runtime with a live identity", () => {
    const result = fields();
    expect(result).toMatchObject({
      reasonCode: "ready",
      permittedOperation: "none",
      recoveryReady: true,
      installTarget: CUA_DRIVER_VERSION,
      guardedInstall: true,
    });
    expect(result.runtimeId).toMatch(/^[0-9a-f]{24}$/);
  });

  it("rotates the runtime identity with the daemon incarnation", () => {
    expect(fields().runtimeId).not.toBe(
      fields({ daemon: daemon({ incarnation: "4.100" }) }).runtimeId,
    );
  });

  it("never gives a retired daemon an identity and offers repair", () => {
    const result = fields({
      daemon: daemon({ state: "degraded", retired: true, incarnation: null }),
    });
    expect(result).toMatchObject({
      runtimeId: null,
      recoveryReady: false,
      reasonCode: "retired",
      permittedOperation: "repair",
    });
  });

  it("ignores a daemon that runs another binary", () => {
    const result = fields({ daemon: daemon({ binaryPath: "/other/cua-driver" }) });
    expect(result).toMatchObject({ runtimeId: null, reasonCode: "daemon-stopped" });
  });

  it("offers install for a missing runtime and nothing for a bundled one", () => {
    expect(fields({ source: "missing", binaryPath: null, validated: false })).toMatchObject({
      permittedOperation: "install",
      reasonCode: "missing",
      runtimeId: null,
    });
    expect(fields({ source: "bundled" }).permittedOperation).toBe("none");
  });

  it("keeps the selection revision stable across daemon restarts of the same selection", () => {
    expect(fields().selectionRevision).toBe(
      fields({ daemon: daemon({ incarnation: "9.100" }) }).selectionRevision,
    );
    expect(fields().selectionRevision).not.toBe(fields({ version: "0.9.1" }).selectionRevision);
  });
});
