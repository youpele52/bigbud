import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";

import {
  ComputerUseOperationBusyError,
  computerUseInstallOutcomeToast,
  computerUseInstallRequest,
  readPairedComputerUseState,
  runComputerUseOperation,
} from "./desktopComputerUseOperations";
import { desktopComputerUseQueryKeys } from "./desktopComputerUseReactQuery";

const status = (overrides: Partial<DesktopComputerUseRuntimeStatus> = {}) =>
  ({
    available: true,
    ready: true,
    version: "0.38.0",
    message: null,
    runtimeId: "rt-1",
    selectionRevision: "sel-1",
    permittedOperation: "repair",
    guardedInstall: true,
    ...overrides,
  }) as DesktopComputerUseRuntimeStatus;

const permissions = (runtimeId: string) =>
  ({ runtimeId, accessState: "granted" }) as DesktopComputerUsePermissionsStatus;

const identity = () => null;

describe("Computer Use operations", () => {
  it("refuses a second operation instead of queueing it", async () => {
    let release!: () => void;
    const first = runComputerUseOperation("install", () => new Promise<void>((r) => (release = r)));
    await expect(runComputerUseOperation("repair", async () => 1)).rejects.toBeInstanceOf(
      ComputerUseOperationBusyError,
    );
    release();
    await first;
    await expect(runComputerUseOperation("repair", async () => 1)).resolves.toBe(1);
  });

  it("pairs status and permission reads for one runtime, retrying once", async () => {
    const queryClient = new QueryClient();
    const ids = ["rt-1", "rt-2", "rt-2", "rt-2"];
    const bridge = {
      getComputerUseRuntimeStatus: vi.fn(async () => status({ runtimeId: ids.shift()! })),
      getComputerUsePermissionsStatus: vi.fn(async () => permissions("rt-2")),
    };
    const paired = await readPairedComputerUseState(bridge, queryClient);
    expect(paired.paired).toBe(true);
    expect(bridge.getComputerUseRuntimeStatus).toHaveBeenCalledTimes(4);

    const mismatched = await readPairedComputerUseState(
      {
        getComputerUseRuntimeStatus: async () => status(),
        getComputerUsePermissionsStatus: async () => permissions("rt-other"),
      },
      queryClient,
    );
    expect(mismatched.paired).toBe(false);
    // An unpaired permission read is never cached as current.
    expect(queryClient.getQueryData(desktopComputerUseQueryKeys.permissions())).toBeNull();
  });

  it("builds a request only for the operation the desktop permits", () => {
    const repair = { kind: "repair", label: "Repair", confirmation: null } as const;
    expect(computerUseInstallRequest(status(), repair)).toEqual({
      intent: "repair",
      expectedSelectionRevision: "sel-1",
    });
    expect(computerUseInstallRequest(status({ permittedOperation: "update" }), repair)).toBeNull();
    expect(computerUseInstallRequest(status({ guardedInstall: false }), repair)).toBeNull();
  });

  it("reports success only for an applied, verified result", () => {
    expect(
      computerUseInstallOutcomeToast({ ok: true, outcome: "applied", status: status() }, identity),
    ).toMatchObject({ type: "success" });
    expect(
      computerUseInstallOutcomeToast({ ok: false, outcome: "applied", status: status() }, identity),
    ).toMatchObject({ type: "warning" });
    expect(
      computerUseInstallOutcomeToast(
        { ok: false, outcome: "cancelled", status: status() },
        identity,
      ),
    ).toBeNull();
    expect(
      computerUseInstallOutcomeToast(
        { ok: false, outcome: "rolled-back", status: status() },
        identity,
      ),
    ).toMatchObject({ type: "error", description: expect.stringContaining("0.38.0") });
    expect(computerUseInstallOutcomeToast({ ok: true, status: status() }, identity)?.type).toBe(
      "error",
    );
  });

  it("never shows a raw desktop message", () => {
    const leaked = status({ message: "code=1: /Users/me/private/cua.sock refused" });
    for (const outcome of ["failed", "rolled-back", "applied"] as const) {
      const toast = computerUseInstallOutcomeToast(
        { ok: false, outcome, status: leaked },
        identity,
      );
      expect(JSON.stringify(toast)).not.toContain("/Users/me");
    }
  });
});
