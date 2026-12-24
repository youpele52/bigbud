import type * as ChildProcess from "node:child_process";

import type { CuaDriverHealthReport } from "./cuaDriver.health";

export interface DaemonState {
  readonly baseDir: string;
  readonly binaryPath: string;
  readonly endpoint: string;
  /** Private run directory holding the socket (Unix) and the PID file. */
  readonly runDir: string;
  /** `--pid-file` inside `runDir`; `null` when the Driver version does not honour it. */
  readonly pidFile: string | null;
  /** Installed `--cursor-theme` id; `null` keeps the Driver's default cursor. */
  readonly cursorTheme: string | null;
  readonly hostBundleId: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Never respawn after an unexpected exit (see `cuaDriverRetiresOnLoss`). */
  readonly retireOnLoss: boolean;
  /** Set once a retiring daemon exited unexpectedly; only a clean restart clears it. */
  retired: boolean;
  /**
   * The backend may use this daemon's endpoint: a validated initial start or a replacement the
   * server acknowledged and Electron activated. Only an activated retiring daemon is recovered
   * through the private channel; a replacement that is still being validated never is.
   */
  activated: boolean;
  child: ChildProcess.ChildProcess | null;
  restartAttempt: number;
  restartTimer: ReturnType<typeof setTimeout> | null;
  stopping: boolean;
  reachable: boolean;
  ready: boolean;
  validated: boolean;
  lastError: string | null;
  healthReport: CuaDriverHealthReport | null;
}

export interface CuaDriverDaemonStatus {
  readonly state: "stopped" | "starting" | "ready" | "restarting" | "degraded";
  readonly binaryPath: string | null;
  readonly lastError: string | null;
  readonly healthSummary: string | null;
  readonly repairRequired: boolean;
  /** A retiring daemon was lost and no replacement has been activated. */
  readonly retired?: boolean;
  /** Generation and PID of the daemon the backend may use; `null` when none is activated. */
  readonly incarnation?: string | null;
  readonly hostBundleId?: string | null;
}

/**
 * Identity of the live daemon process the backend may use: its runtime generation plus PID, so
 * a same-endpoint respawn of a reviewed release rotates it too. `null` when none is activated.
 */
function daemonIncarnation(state: DaemonState): string | null {
  if (!state.activated || state.retired || state.stopping || !state.child?.pid) return null;
  const generation = Number(state.environment.BIGBUD_CUA_RUNTIME_GENERATION);
  return Number.isSafeInteger(generation) && generation > 0
    ? `${generation}.${state.child.pid}`
    : null;
}

export function cuaDriverDaemonStatusOf(state: DaemonState | null): CuaDriverDaemonStatus {
  const status = daemonStatusOf(state);
  return state
    ? {
        ...status,
        retired: state.retired,
        incarnation: daemonIncarnation(state),
        hostBundleId: state.hostBundleId,
      }
    : { ...status, retired: false, incarnation: null, hostBundleId: null };
}

function daemonStatusOf(state: DaemonState | null): CuaDriverDaemonStatus {
  if (!state) {
    return {
      state: "stopped",
      binaryPath: null,
      lastError: null,
      healthSummary: null,
      repairRequired: true,
    };
  }
  const healthSummary = state.healthReport?.overall ?? null;
  const repairRequired = state.healthReport?.repairRequired ?? true;
  if (state.stopping) {
    return {
      state: "stopped",
      binaryPath: state.binaryPath,
      lastError: state.lastError,
      healthSummary,
      repairRequired,
    };
  }
  if (state.retired) {
    return {
      state: "degraded",
      binaryPath: state.binaryPath,
      lastError: state.lastError,
      healthSummary,
      repairRequired: true,
    };
  }
  if (state.ready && state.child) {
    return {
      state: "ready",
      binaryPath: state.binaryPath,
      lastError: null,
      healthSummary,
      repairRequired: false,
    };
  }
  if (state.reachable && state.child) {
    return {
      state: "degraded",
      binaryPath: state.binaryPath,
      lastError: state.lastError,
      healthSummary,
      repairRequired,
    };
  }
  if (state.restartTimer) {
    return {
      state: "restarting",
      binaryPath: state.binaryPath,
      lastError: state.lastError,
      healthSummary,
      repairRequired: true,
    };
  }
  return {
    state: state.child ? "starting" : "degraded",
    binaryPath: state.binaryPath,
    lastError: state.lastError,
    healthSummary,
    repairRequired: true,
  };
}
