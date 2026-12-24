import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";
import { describe, expect, it, vi } from "vitest";

import { cuaDriverUpdateConfirmation, installCuaDriverGuarded } from "./cuaDriver.guardedInstall";

function status(overrides: Partial<DesktopComputerUseRuntimeStatus> = {}) {
  return {
    available: true,
    ready: true,
    repairRequired: false,
    state: "ready",
    source: "managed",
    binaryPath: "/base/versions/0.9.1-a/cua-driver",
    version: "0.9.1",
    expectedVersion: "0.38.0",
    installTarget: "0.38.0",
    permittedOperation: "update",
    selectionRevision: "rev-1",
    message: null,
    ...overrides,
  } as DesktopComputerUseRuntimeStatus;
}

function deps(statuses: DesktopComputerUseRuntimeStatus[], confirmed = true) {
  let index = 0;
  const getStatus = vi.fn(async () => statuses[Math.min(index++, statuses.length - 1)]!);
  const applied: DesktopComputerUseInstallResult = {
    ok: true,
    outcome: "applied",
    status: status({ version: "0.38.0", permittedOperation: "none" }),
  };
  const install = vi.fn(async (precheck: () => Promise<string | null>) => {
    const stale = await precheck();
    return stale
      ? ({ ok: false, outcome: "unchanged", status: status({ message: stale }) } as const)
      : applied;
  });
  const confirmUpdate = vi.fn(async () => confirmed);
  return { getStatus, install, confirmUpdate };
}

describe("installCuaDriverGuarded", () => {
  it("applies a confirmed update whose revision still matches under the lock", async () => {
    const d = deps([status()]);
    const result = await installCuaDriverGuarded(
      { intent: "update", expectedSelectionRevision: "rev-1" },
      d,
    );
    expect(result.outcome).toBe("applied");
    expect(d.confirmUpdate).toHaveBeenCalledWith(expect.stringContaining("from 0.9.1 to 0.38.0"));
    expect(d.install).toHaveBeenCalledTimes(1);
  });

  it("returns cancelled without installing when the update is declined", async () => {
    const d = deps([status()], false);
    const result = await installCuaDriverGuarded(
      { intent: "update", expectedSelectionRevision: "rev-1" },
      d,
    );
    expect(result).toMatchObject({ ok: false, outcome: "cancelled" });
    expect(d.install).not.toHaveBeenCalled();
  });

  it("leaves a selection that changed during the confirmation unchanged", async () => {
    const d = deps([status(), status({ selectionRevision: "rev-2" })]);
    const result = await installCuaDriverGuarded(
      { intent: "update", expectedSelectionRevision: "rev-1" },
      d,
    );
    expect(result.outcome).toBe("unchanged");
    expect(d.install).not.toHaveBeenCalled();
  });

  it("rechecks under the install lock and changes nothing when the selection moved", async () => {
    const d = deps([
      status({ permittedOperation: "repair" }),
      status({ permittedOperation: "repair", selectionRevision: "rev-2" }),
    ]);
    const result = await installCuaDriverGuarded(
      { intent: "repair", expectedSelectionRevision: "rev-1" },
      d,
    );
    expect(result.outcome).toBe("unchanged");
    expect(d.confirmUpdate).not.toHaveBeenCalled();
  });

  it("rejects a stale intent, a malformed request and a legacy update", async () => {
    for (const request of [
      { intent: "repair", expectedSelectionRevision: "rev-1" },
      { intent: "update", expectedSelectionRevision: "rev-0" },
      { intent: "update", expectedSelectionRevision: "rev-1", path: "/tmp/evil" },
      "update",
      undefined,
    ]) {
      const d = deps([status()]);
      const result = await installCuaDriverGuarded(request, d);
      if (request && typeof request === "object" && "path" in request) {
        // Extra fields are ignored; only the two known fields are read.
        expect(result.outcome).toBe("applied");
        continue;
      }
      expect(result.outcome).toBe("unchanged");
      expect(d.install).not.toHaveBeenCalled();
    }
  });

  it("allows a legacy no-argument repair and reports a thrown install as failed", async () => {
    const d = deps([status({ permittedOperation: "repair" })]);
    d.install.mockRejectedValueOnce(new Error("disk full"));
    const result = await installCuaDriverGuarded(undefined, d);
    expect(result).toMatchObject({ ok: false, outcome: "failed" });
    expect(result.status.message).toBe("disk full");
  });

  it("describes an unknown installed release in the confirmation", () => {
    expect(cuaDriverUpdateConfirmation(status({ version: null }))).toContain(
      "from the installed release to 0.38.0",
    );
  });
});
