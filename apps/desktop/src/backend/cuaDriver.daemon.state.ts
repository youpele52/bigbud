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
}

export function cuaDriverDaemonStatusOf(state: DaemonState | null): CuaDriverDaemonStatus {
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
