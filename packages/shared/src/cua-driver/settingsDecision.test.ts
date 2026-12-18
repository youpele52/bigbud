import { describe, expect, it } from "vitest";
import type {
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

import { decideComputerUseDriver, isComputerUseAutomationReady } from "./settingsDecision.ts";

function status(overrides: Partial<DesktopComputerUseRuntimeStatus> = {}) {
  return {
    available: true,
    ready: true,
    repairRequired: false,
    state: "ready",
    source: "managed",
    binaryPath: null,
    version: "0.38.0",
    expectedVersion: "0.38.0",
    manifestSchema: "1",
    policyVersion: "1",
    policySha256: null,
    daemonState: "ready",
    platform: "darwin",
    architecture: "arm64",
    platformHealth: "ready",
    healthSummary: "ok",
    lastError: null,
    message: null,
    diagnostics: null,
    runtimeId: "rt-1",
    selectionRevision: "sel-1",
    recoveryReady: true,
    reasonCode: "ready",
    permittedOperation: "none",
    installTarget: "0.38.0",
    guardedInstall: true,
    ...overrides,
  } satisfies DesktopComputerUseRuntimeStatus;
}

function permissions(
  overrides: Partial<DesktopComputerUsePermissionsStatus> = {},
): DesktopComputerUsePermissionsStatus {
  return {
    runtimeAvailable: true,
    granted: true,
    message: null,
    permissions: [],
    runtimeId: "rt-1",
    accessState: "granted",
    ...overrides,
  };
}

const input = (
  s: DesktopComputerUseRuntimeStatus | null,
  p: DesktopComputerUsePermissionsStatus | null = permissions(),
  extra: { enabled?: boolean; loading?: boolean; operationPending?: boolean } = {},
) => ({
  status: s,
  permissions: p,
  enabled: true,
  loading: false,
  operationPending: false,
  ...extra,
});

describe("Computer Use driver decision", () => {
  it("reports ready only for a paired, recovered, granted runtime", () => {
    expect(decideComputerUseDriver(input(status()))).toMatchObject({
      headline: "Ready",
      tone: "success",
      automationReady: true,
    });
    for (const blocked of [
      input(status(), permissions({ runtimeId: "rt-2" })),
      input(status({ recoveryReady: false })),
      input(status(), null),
      input(status(), permissions(), { enabled: false }),
      input(status(), permissions(), { operationPending: true }),
      input(status({ runtimeId: null }), permissions({ runtimeId: null })),
    ]) {
      expect(isComputerUseAutomationReady(blocked)).toBe(false);
    }
  });

  it("never treats a partial or unknown grant as ready", () => {
    expect(
      decideComputerUseDriver(input(status(), permissions({ accessState: "unknown" }))),
    ).toMatchObject({ headline: "Access not confirmed", offerAccessCheck: true, tone: "warning" });
    expect(
      decideComputerUseDriver(input(status(), permissions({ accessState: "pending" }))),
    ).toMatchObject({ headline: "Waiting for approval", offerAccessCheck: false });
    expect(
      decideComputerUseDriver(input(status(), permissions({ accessState: "access-needed" }))),
    ).toMatchObject({ headline: "Access needed", action: { kind: "check-health" } });
  });

  it("offers install only for a confirmed missing runtime and the build target", () => {
    const decision = decideComputerUseDriver(
      input(
        status({
          source: "missing",
          ready: false,
          reasonCode: "missing",
          permittedOperation: "install",
        }),
      ),
    );
    expect(decision).toMatchObject({ headline: "Not installed", action: { kind: "install" } });
    expect(decision.action.label).toBe("Install Cua Driver 0.38.0");
  });

  it("requires a confirmation naming both versions for an update", () => {
    const decision = decideComputerUseDriver(
      input(status({ version: "0.9.1", reasonCode: "outdated", permittedOperation: "update" })),
    );
    expect(decision.action).toMatchObject({ kind: "update", label: "Update to 0.38.0" });
    expect(decision.action.confirmation).toContain("from 0.9.1 to 0.38.0");
  });

  it("keeps a working older driver usable while the update is offered", () => {
    const decision = decideComputerUseDriver(
      input(
        status({ version: "0.9.1", reasonCode: "outdated", permittedOperation: "update" }),
        undefined,
        {
          enabled: true,
        },
      ),
    );
    expect(decision).toMatchObject({
      headline: "Ready · update available",
      automationReady: true,
      action: { kind: "update" },
    });
  });

  it("treats a driver degraded only by permissions as an access problem", () => {
    const degraded = status({ ready: false, state: "degraded", reasonCode: "access-needed" });
    for (const p of [permissions({ accessState: "access-needed", granted: false }), null]) {
      expect(decideComputerUseDriver(input(degraded, p))).toMatchObject({
        headline: expect.stringMatching(/^Access (needed|not confirmed)$/),
        offerAccessCheck: true,
        automationReady: false,
      });
    }
    expect(
      decideComputerUseDriver(input(status({ ready: false, reasonCode: "degraded" }))).headline,
    ).toBe("Needs repair");
  });

  it("never offers managed operations for bundled or system drivers", () => {
    expect(
      decideComputerUseDriver(input(status({ source: "bundled", reasonCode: "bundled-damaged" })))
        .action.kind,
    ).toBe("check-health");
    expect(
      decideComputerUseDriver(input(status({ source: "system", reasonCode: "system-runtime" })))
        .action.kind,
    ).toBe("check-health");
  });

  it("shows starting, retired and unavailable states without misleading actions", () => {
    expect(decideComputerUseDriver(input(status({ reasonCode: "starting" })))).toMatchObject({
      tone: "progress",
      action: { kind: "none" },
    });
    expect(
      decideComputerUseDriver(
        input(status({ ready: false, reasonCode: "retired", permittedOperation: "repair" })),
      ),
    ).toMatchObject({ headline: "Stopped: restart required", action: { kind: "repair" } });
    expect(decideComputerUseDriver(input(null, null, { loading: true })).headline).toBe(
      "Checking Computer Use",
    );
    expect(decideComputerUseDriver(input(null, null)).tone).toBe("warning");
  });

  it("keeps an older bridge on status and passive rechecks", () => {
    const decision = decideComputerUseDriver(
      input(status({ guardedInstall: false }), permissions()),
    );
    expect(decision).toMatchObject({
      action: { kind: "check-health" },
      offerAccessCheck: false,
      automationReady: false,
    });
  });

  it("hides operations while another one is pending", () => {
    expect(
      decideComputerUseDriver(
        input(
          status({ ready: false, reasonCode: "incompatible", permittedOperation: "repair" }),
          null,
          {
            operationPending: true,
          },
        ),
      ).action.kind,
    ).toBe("none");
  });
});
