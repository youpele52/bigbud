import {
  CUA_DRIVER_POLICY_SHA256,
  CUA_DRIVER_POLICY_VERSION,
} from "@bigbud/shared/cua-driver/policy";
import { findCuaDriverReleaseProfile } from "@bigbud/shared/cua-driver/policyProfile";
import { CUA_DRIVER_VERSION } from "@bigbud/shared/cua-driver/release";
import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";

import {
  checkComputerUsePermissions,
  cuaDriverAccessState,
  missingComputerUsePermissionsStatus,
} from "./cuaDriver.permissions";
import {
  installAndHandOffManagedRuntime,
  recoverManagedInstallAtStartup,
} from "./cuaDriver.install.handoff";
import {
  getCuaDriverDaemonEnvironment,
  getCuaDriverDaemonStatus,
  refreshCuaDriverDaemonHealth,
} from "./cuaDriver.daemon";
import { resolvePrivateStateHome } from "./cuaDriver.paths";
import {
  cuaDriverSelectionFields,
  isCuaDriverPlatformSupported,
} from "./cuaDriver.statusSelection";
import { resolveComputerUseRuntime } from "./cuaDriver.runtime";
import { verifyCuaDriverRuntime, type VerifiedCuaDriverRuntime } from "./cuaDriver.identity";
import { cuaDriverRuntimeKey, getCuaDriverStartupFailure } from "./cuaDriver.startupFailure";

function missingStatus(): DesktopComputerUseRuntimeStatus {
  const daemon = getCuaDriverDaemonStatus();
  const platformSupported = isCuaDriverPlatformSupported();
  return {
    available: false,
    ready: false,
    repairRequired: platformSupported,
    state: platformSupported ? "missing" : "unavailable",
    source: "missing",
    binaryPath: null,
    version: null,
    expectedVersion: CUA_DRIVER_VERSION,
    manifestSchema: null,
    policyVersion: null,
    policySha256: null,
    daemonState: daemon.state,
    platform: process.platform,
    architecture: process.arch,
    platformHealth: platformSupported ? "degraded" : "unsupported",
    healthSummary: daemon.healthSummary,
    lastError: daemon.lastError,
    message: "Computer Use runtime is not installed yet.",
    diagnostics: null,
    ...cuaDriverSelectionFields({
      source: "missing",
      binaryPath: null,
      version: null,
      policySha256: null,
      validated: false,
      policyMismatch: false,
      daemon,
    }),
  };
}

export async function getComputerUseRuntimeStatus(
  baseDir: string,
): Promise<DesktopComputerUseRuntimeStatus> {
  const runtime = resolveComputerUseRuntime(baseDir);
  if (!runtime.binaryPath || runtime.source === "missing") {
    return missingStatus();
  }

  let verified: VerifiedCuaDriverRuntime | null = null;
  let compatibilityError = getCuaDriverStartupFailure(
    cuaDriverRuntimeKey(baseDir, runtime.binaryPath, runtime.policyPath),
  );
  try {
    verified = await verifyCuaDriverRuntime({
      binaryPath: runtime.binaryPath,
      policyPath: runtime.policyPath,
      expectedVersion: runtime.verifiedVersion,
      stateHome: resolvePrivateStateHome(baseDir, runtime.verifiedVersion),
    });
  } catch (error) {
    compatibilityError = error instanceof Error ? error.message : String(error);
  }
  const manifest = verified?.manifest ?? null;
  const expectedPolicy = (runtime.verifiedVersion &&
    findCuaDriverReleaseProfile(runtime.verifiedVersion)?.policy) || {
    version: CUA_DRIVER_POLICY_VERSION,
    sha256: CUA_DRIVER_POLICY_SHA256,
  };
  const daemon = getCuaDriverDaemonStatus();
  const runtimeValidated =
    manifest !== null && runtime.policyPath !== null && compatibilityError === null;
  const ready =
    daemon.state === "ready" && daemon.binaryPath === runtime.binaryPath && runtimeValidated;
  const repairRequired =
    !runtimeValidated ||
    daemon.state === "stopped" ||
    (daemon.state === "degraded" && daemon.repairRequired);
  const policySha256 = runtime.policyPath
    ? (verified?.profile.policy ?? expectedPolicy).sha256
    : null;
  return {
    available: true,
    ready,
    repairRequired,
    state: ready
      ? "ready"
      : !runtimeValidated
        ? "incompatible"
        : daemon.state === "starting" || daemon.state === "restarting"
          ? "starting"
          : daemon.state === "degraded"
            ? "degraded"
            : "installed-unvalidated",
    source: runtime.source,
    binaryPath: runtime.binaryPath,
    version: manifest?.binary_version ?? runtime.version,
    expectedVersion: CUA_DRIVER_VERSION,
    manifestSchema: manifest?.schema_version ?? null,
    // The policy whose digest runtime resolution already checked for this source: the named
    // release's policy, else v1. Never the install default for another release.
    policyVersion: runtime.policyPath ? (verified?.profile.policy ?? expectedPolicy).version : null,
    policySha256,
    daemonState: daemon.state,
    platform: process.platform,
    architecture: process.arch,
    platformHealth: daemon.healthSummary === "ok" ? "ready" : "degraded",
    healthSummary: daemon.healthSummary,
    lastError:
      compatibilityError ?? (daemon.binaryPath === runtime.binaryPath ? daemon.lastError : null),
    message:
      compatibilityError ?? (runtime.policyPath ? null : "Computer Use runtime policy is missing."),
    diagnostics: null,
    ...cuaDriverSelectionFields({
      source: runtime.source,
      binaryPath: runtime.binaryPath,
      version: runtime.verifiedVersion ?? manifest?.binary_version ?? runtime.version,
      policySha256,
      validated: runtimeValidated,
      policyMismatch: runtime.policyPath === null,
      daemon,
    }),
  };
}

export function resolveComputerUseRuntimeEnv(baseDir: string): NodeJS.ProcessEnv {
  const runtime = resolveComputerUseRuntime(baseDir);
  if (!runtime.binaryPath || runtime.source === "missing") {
    return {};
  }

  return {
    BIGBUD_CUA_DRIVER_PATH: runtime.binaryPath,
    ...(runtime.policyPath ? { CUA_DRIVER_POLICY_FILE: runtime.policyPath } : {}),
  };
}

/**
 * Explicit install or repair. A bundled runtime is never replaced; it is refreshed and judged
 * by its post-refresh status, never by the request succeeding. A managed runtime is staged,
 * validated, switched and handed off, rolling back to the prior pointers on failure.
 */
export async function installComputerUseRuntime(
  baseDir: string,
  hostBundleId: string,
  refresh: () => Promise<void>,
  precheck?: () => Promise<string | null>,
): Promise<DesktopComputerUseInstallResult> {
  const getStatus = () => getComputerUseRuntimeStatus(baseDir);
  const currentStatus = await getStatus();
  if (currentStatus.available && currentStatus.source === "bundled") {
    // A guarded request was permitted for another selection; a bundled driver is never replaced.
    if (precheck) {
      return {
        ok: false,
        outcome: "unchanged",
        status: { ...currentStatus, message: "Computer Use changed." },
      };
    }
    await refresh();
    const status = await getStatus();
    return { ok: !status.repairRequired, outcome: "applied", status };
  }
  return installAndHandOffManagedRuntime({
    baseDir,
    hostBundleId,
    getStatus,
    refresh,
    ...(precheck ? { precheck } : {}),
    inUsePaths: () => {
      const binaryPath = getCuaDriverDaemonStatus().binaryPath;
      return binaryPath ? [binaryPath] : [];
    },
  });
}

/** Resolve an interrupted install before the backend (and its daemon) first starts. */
export function recoverComputerUseInstall(baseDir: string): void {
  try {
    recoverManagedInstallAtStartup(baseDir);
  } catch (error) {
    console.error(
      "[computer-use] Install recovery failed; runtime selection validates anyway.",
      error,
    );
  }
}

export async function runComputerUseDoctor(
  baseDir: string,
): Promise<DesktopComputerUseRuntimeStatus> {
  const runtime = resolveComputerUseRuntime(baseDir);
  if (!runtime.binaryPath || runtime.source === "missing") {
    return missingStatus();
  }

  const failure = getCuaDriverStartupFailure(
    cuaDriverRuntimeKey(baseDir, runtime.binaryPath, runtime.policyPath),
  );
  if (failure)
    return {
      ...(await getComputerUseRuntimeStatus(baseDir)),
      message: failure,
      diagnostics: failure,
    };
  const health = await refreshCuaDriverDaemonHealth();
  const status = await getComputerUseRuntimeStatus(baseDir);
  return {
    ...status,
    message:
      health.overall === "ok"
        ? "Computer Use health checks passed."
        : `Computer Use health is ${health.overall}.`,
    diagnostics: health.diagnostics,
  };
}

function unreadyComputerUsePermissionsStatus(
  status: DesktopComputerUseRuntimeStatus,
): DesktopComputerUsePermissionsStatus {
  return missingComputerUsePermissionsStatus(
    `Computer Use runtime is ${status.state}. Repair the runtime before checking desktop permissions.`,
  );
}

/**
 * Pair a permission read with the runtime it was read from and its derived access state. The
 * daemon must be the same process before and after the read, else the read is not paired.
 */
async function pairedPermissions(
  status: DesktopComputerUseRuntimeStatus,
  read: () => Promise<DesktopComputerUsePermissionsStatus>,
): Promise<DesktopComputerUsePermissionsStatus> {
  const before = getCuaDriverDaemonStatus().incarnation ?? null;
  const permissions = await read();
  const after = getCuaDriverDaemonStatus().incarnation ?? null;
  return {
    ...permissions,
    runtimeId: before !== null && before === after ? (status.runtimeId ?? null) : null,
    accessState: cuaDriverAccessState(permissions),
  };
}

export async function getComputerUsePermissionsStatus(
  baseDir: string,
): Promise<DesktopComputerUsePermissionsStatus> {
  const status = await getComputerUseRuntimeStatus(baseDir);
  return pairedPermissions(status, () => readPermissionsFor(baseDir, status, "checking"));
}

export async function requestComputerUsePermissions(
  baseDir: string,
): Promise<DesktopComputerUsePermissionsStatus> {
  // macOS presents independent TCC dialogs for each capability. We deliberately
  // do not trigger them here: the desktop UI links users to the relevant System
  // Settings panes, then rechecks the host-owned grants without a prompt cascade.
  const status = await getComputerUseRuntimeStatus(baseDir);
  return pairedPermissions(status, () => readPermissionsFor(baseDir, status, "requesting"));
}

async function readPermissionsFor(
  baseDir: string,
  status: DesktopComputerUseRuntimeStatus,
  verb: "checking" | "requesting",
): Promise<DesktopComputerUsePermissionsStatus> {
  if (status.repairRequired) {
    return unreadyComputerUsePermissionsStatus(status);
  }
  const runtime = resolveComputerUseRuntime(baseDir);
  if (!runtime.binaryPath || runtime.source === "missing") {
    return missingComputerUsePermissionsStatus(
      `Install the Computer Use runtime before ${verb} desktop permissions.`,
    );
  }
  const environment = getCuaDriverDaemonEnvironment();
  if (!environment) {
    return missingComputerUsePermissionsStatus(
      "The embedded Computer Use daemon is not available yet.",
    );
  }
  return checkComputerUsePermissions({
    binaryPath: runtime.binaryPath,
    environment,
  });
}
