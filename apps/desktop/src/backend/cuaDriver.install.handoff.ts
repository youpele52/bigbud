import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

import { stageAndCommitManagedRuntime } from "./cuaDriver.install";
import { acquireInstallLock, InstallLockBusyError } from "./cuaDriver.install.lock";
import type { ManagedInstallSteps } from "./cuaDriver.install.steps";
import {
  cleanupUnreferencedVersions,
  confirmInstallTransaction,
  recoverInstallTransaction,
  rollbackInstallTransaction,
  type InstallTransactionRecovery,
} from "./cuaDriver.install.transaction";
import { resolveManagedPaths } from "./cuaDriver.paths";

export interface ManagedInstallHandOff {
  readonly baseDir: string;
  readonly hostBundleId: string;
  readonly getStatus: () => Promise<DesktopComputerUseRuntimeStatus>;
  /** The user-initiated lifecycle refresh: stops the backend and daemon, then starts both. */
  readonly refresh: () => Promise<void>;
  /** Binaries a running process still uses; their generations survive cleanup. */
  readonly inUsePaths: () => string[];
  readonly steps?: ManagedInstallSteps;
  /**
   * Re-checked under the install lock, immediately before acting: a non-null message means the
   * selection changed since the request was guarded, and nothing is changed.
   */
  readonly precheck?: () => Promise<string | null>;
}

let installPromise: Promise<DesktopComputerUseInstallResult> | null = null;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The switch is kept only when the status resolves the new generation, the daemon runs that
 * binary, and it is ready or degraded by permissions alone. A pending prompt, a restarting
 * daemon or a fallback to another generation is not proof of a working runtime.
 */
function handOffSucceeded(
  status: DesktopComputerUseRuntimeStatus,
  expectedBinaryPath: unknown,
  inUsePaths: readonly string[],
): boolean {
  return (
    status.available &&
    !status.repairRequired &&
    status.binaryPath === expectedBinaryPath &&
    status.binaryPath !== null &&
    inUsePaths.includes(status.binaryPath) &&
    (status.daemonState === "ready" || status.daemonState === "degraded")
  );
}

async function failed(
  input: ManagedInstallHandOff,
  message: string,
  outcome: "failed" | "rolled-back" | "unchanged" = "failed",
): Promise<DesktopComputerUseInstallResult> {
  const status = await input.getStatus();
  return { ok: false, outcome, status: { ...status, message } };
}

async function installUnderLock(
  input: ManagedInstallHandOff,
): Promise<DesktopComputerUseInstallResult> {
  const staged = await stageAndCommitManagedRuntime({
    baseDir: input.baseDir,
    hostBundleId: input.hostBundleId,
    protectedPaths: input.inUsePaths(),
    ...(input.steps ? { steps: input.steps } : {}),
  });
  if (!staged.ok) return failed(input, staged.message);

  // The refresh quiesces the old generation (backend and daemon stop) before the new one
  // starts; a failure here or a failed health check restores the prior pointers.
  let handOffError: string | null = null;
  try {
    await input.refresh();
    const status = await input.getStatus();
    if (handOffSucceeded(status, staged.transaction.nextActive.binaryPath, input.inUsePaths())) {
      confirmInstallTransaction(input.baseDir, input.inUsePaths());
      return { ok: true, outcome: "applied", status };
    }
    handOffError = status.lastError ?? status.message ?? "the runtime health check failed";
  } catch (error) {
    handOffError = errorMessage(error);
  }

  const restored = rollbackInstallTransaction(input.baseDir);
  let restoreError: string | null = restored ? null : "the install record was unreadable";
  try {
    await input.refresh();
  } catch (error) {
    restoreError ??= errorMessage(error);
  }
  cleanupUnreferencedVersions(input.baseDir, input.inUsePaths());
  return failed(
    input,
    `The new Computer Use runtime failed after switching (${handOffError}); ` +
      (restored
        ? `the previous runtime was restored${restoreError ? ` but did not restart (${restoreError}).` : "."}`
        : `the previous runtime could not be restored (${restoreError}).`),
    restored && restoreError === null ? "rolled-back" : "failed",
  );
}

async function installExclusive(
  input: ManagedInstallHandOff,
): Promise<DesktopComputerUseInstallResult> {
  let release: () => void;
  try {
    release = acquireInstallLock(resolveManagedPaths(input.baseDir).lockPath);
  } catch (error) {
    if (error instanceof InstallLockBusyError) return failed(input, error.message, "unchanged");
    throw error;
  }
  try {
    const stale = await input.precheck?.();
    if (stale) return await failed(input, stale, "unchanged");
    return await installUnderLock(input);
  } finally {
    release();
  }
}

/**
 * Explicit install or repair of the managed runtime, then hand-off: one install per process
 * at a time, one per base directory across processes. A working runtime stays active until
 * the new generation is validated, switched and healthy after the refresh.
 */
export function installAndHandOffManagedRuntime(
  input: ManagedInstallHandOff,
): Promise<DesktopComputerUseInstallResult> {
  if (installPromise) {
    // A guarded request never joins another operation's install: it did not confirm that work.
    if (input.precheck) {
      return failed(input, "Another Computer Use driver operation is in progress.", "unchanged");
    }
    return installPromise;
  }
  const request = installExclusive(input).finally(() => {
    if (installPromise === request) installPromise = null;
  });
  installPromise = request;
  return request;
}

/**
 * Resolve an install transaction a crashed process left behind, before the daemon starts.
 * Skipped while another live process holds the install lock: that process owns the record.
 */
export function recoverManagedInstallAtStartup(
  baseDir: string,
): InstallTransactionRecovery | "busy" {
  let release: () => void;
  try {
    release = acquireInstallLock(resolveManagedPaths(baseDir).lockPath);
  } catch (error) {
    if (error instanceof InstallLockBusyError) return "busy";
    throw error;
  }
  try {
    return recoverInstallTransaction(baseDir);
  } finally {
    release();
  }
}
