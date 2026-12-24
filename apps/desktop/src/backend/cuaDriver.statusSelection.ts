import type {
  DesktopComputerUseOperation,
  DesktopComputerUseReasonCode,
  DesktopComputerUseRuntimeSource,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";
import { CUA_DRIVER_VERSION } from "@bigbud/shared/cua-driver/release";

import type { CuaDriverDaemonStatus } from "./cuaDriver.daemon.state";
import {
  cuaDriverPermittedOperation,
  cuaDriverReasonCode,
  cuaDriverRuntimeId,
  cuaDriverSelectionRevision,
  type CuaDriverSelectionFacts,
} from "./cuaDriver.selection";

/** The guarded-install fields every runtime status carries (Phase 5A). */
export interface CuaDriverSelectionStatusFields {
  readonly runtimeId: string | null;
  readonly selectionRevision: string;
  readonly recoveryReady: boolean;
  readonly reasonCode: DesktopComputerUseReasonCode;
  readonly permittedOperation: DesktopComputerUseOperation;
  readonly installTarget: string;
  readonly guardedInstall: true;
}

export function isCuaDriverPlatformSupported(): boolean {
  return (
    (process.platform === "darwin" ||
      process.platform === "linux" ||
      process.platform === "win32") &&
    (process.arch === "arm64" || process.arch === "x64")
  );
}

export function cuaDriverSelectionFields(input: {
  readonly source: DesktopComputerUseRuntimeSource;
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly policySha256: string | null;
  readonly validated: boolean;
  readonly policyMismatch: boolean;
  readonly daemon: CuaDriverDaemonStatus;
}): CuaDriverSelectionStatusFields {
  const { daemon } = input;
  // Only the daemon running this selection's binary describes it.
  const ownDaemon = daemon.binaryPath === input.binaryPath;
  const facts: CuaDriverSelectionFacts = {
    platformSupported: isCuaDriverPlatformSupported(),
    source: input.source,
    binaryPath: input.binaryPath,
    version: input.version,
    policySha256: input.policySha256,
    target: CUA_DRIVER_VERSION,
    validated: input.validated,
    policyMismatch: input.policyMismatch,
    daemonState: ownDaemon ? daemon.state : "stopped",
    daemonRepairRequired: ownDaemon ? daemon.repairRequired : true,
    daemonRetired: ownDaemon && daemon.retired === true,
    // An update keeps the current validated managed generation as its rollback.
    rollbackAvailable: input.source === "managed" && input.validated && input.version !== null,
    hostBundleId: daemon.hostBundleId ?? "",
    incarnation: ownDaemon ? (daemon.incarnation ?? null) : null,
  };
  const runtimeId = input.validated ? cuaDriverRuntimeId(facts) : null;
  return {
    runtimeId,
    selectionRevision: cuaDriverSelectionRevision(facts),
    recoveryReady: runtimeId !== null && facts.daemonState === "ready" && !facts.daemonRetired,
    reasonCode: cuaDriverReasonCode(facts),
    permittedOperation: cuaDriverPermittedOperation(facts),
    installTarget: CUA_DRIVER_VERSION,
    guardedInstall: true,
  };
}
