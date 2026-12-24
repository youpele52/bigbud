import type * as ChildProcess from "node:child_process";
import * as FS from "node:fs";

import { cuaDriverEmbeddedEnvironment } from "@bigbud/shared/cua-driver/invocation";
import { CUA_DRIVER_RETIRED_MESSAGE } from "@bigbud/shared/cua-driver/runtimeProfile";

import { stopChildProcessTreeAndWait } from "./backendShutdown";
import { resolvePrivateEndpoint } from "./cuaDriver.daemon.paths";
import type { DaemonState } from "./cuaDriver.daemon.state";
import type { CuaDriverHealthReport } from "./cuaDriver.health";
import { stopCuaDriverMcpClient } from "./cuaDriver.mcpClient";
import {
  activateCuaDaemon,
  announceCuaDaemonReady,
  announceCuaDaemonRetired,
} from "./cuaDriver.recoveryChannel";

/** One bounded budget for the whole hand-off: exit, respawn, health, denial probe and ack. */
export const CUA_RECOVERY_BUDGET_MS = 20_000;

export interface CuaDaemonRecoveryDeps {
  readonly current: () => DaemonState | null;
  readonly nextGeneration: () => number;
  /** Makes `next` the current daemon and spawns it. */
  readonly adopt: (next: DaemonState) => void;
  /** Bounded readiness: status, policy denial probe, then health. */
  readonly waitUntilReady: (state: DaemonState) => Promise<CuaDriverHealthReport | null>;
  readonly applyHealthReport: (state: DaemonState, report: CuaDriverHealthReport) => void;
}

let recovery: Promise<void> | null = null;

const remaining = (deadline: number) => Math.max(0, deadline - Date.now());

function waitForExit(child: ChildProcess.ChildProcess | null, timeoutMs: number): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Same binary, state root, host identity and profile; fresh endpoint and generation only. */
function replacementState(previous: DaemonState, generation: number): DaemonState {
  const { endpoint, runDir, pidFile } = resolvePrivateEndpoint(previous.baseDir);
  return {
    ...previous,
    endpoint,
    runDir,
    pidFile: previous.pidFile ? pidFile : null,
    environment: {
      ...previous.environment,
      BIGBUD_CUA_RUNTIME_GENERATION: String(generation),
      ...cuaDriverEmbeddedEnvironment(endpoint, previous.hostBundleId),
    },
    retired: false,
    activated: false,
    child: null,
    restartAttempt: 0,
    restartTimer: null,
    stopping: false,
    reachable: false,
    ready: false,
    validated: false,
    lastError: null,
    healthReport: null,
  };
}

/** A replacement that was never activated stays retired: status reports repair required. */
async function abandon(next: DaemonState, deps: CuaDaemonRecoveryDeps, reason: string) {
  if (deps.current() !== next || next.stopping) return;
  next.retired = true;
  next.reachable = false;
  next.ready = false;
  next.lastError = `${CUA_DRIVER_RETIRED_MESSAGE} (${reason})`;
  stopCuaDriverMcpClient();
  const child = next.child;
  if (child) await stopChildProcessTreeAndWait(child, new WeakSet(), 5_000).catch(() => undefined);
  FS.rmSync(next.runDir, { recursive: true, force: true });
}

async function runRecovery(previous: DaemonState, deps: CuaDaemonRecoveryDeps): Promise<void> {
  if (!previous.retireOnLoss || !previous.retired || !previous.activated) return;
  const deadline = Date.now() + CUA_RECOVERY_BUDGET_MS;
  const incarnation = announceCuaDaemonRetired();
  if (incarnation === null) return;
  await waitForExit(previous.child, remaining(deadline));
  // Never place a replacement beside a surviving process; the old endpoint is then fenced.
  if (previous.child && previous.child.exitCode === null && previous.child.signalCode === null)
    return;
  FS.rmSync(previous.runDir, { recursive: true, force: true });
  if (deps.current() !== previous || previous.stopping) return;
  let next: DaemonState;
  try {
    next = replacementState(previous, deps.nextGeneration());
  } catch (error) {
    previous.lastError = `${CUA_DRIVER_RETIRED_MESSAGE} (${String(error).slice(-512)})`;
    return;
  }
  deps.adopt(next);
  try {
    await completeReplacement(next, incarnation, deadline, deps);
  } catch (error) {
    await abandon(next, deps, `recovery failed: ${String(error).slice(-256)}`);
  }
}

async function completeReplacement(
  next: DaemonState,
  incarnation: number,
  deadline: number,
  deps: CuaDaemonRecoveryDeps,
): Promise<void> {
  const stale = () => deps.current() !== next || next.stopping || next.retired;
  const health = await deps.waitUntilReady(next);
  if (!health || stale()) return abandon(next, deps, "replacement did not become ready");
  deps.applyHealthReport(next, health);
  const generation = next.environment.BIGBUD_CUA_RUNTIME_GENERATION;
  const profile = next.environment.BIGBUD_CUA_RELEASE_PROFILE;
  const acked =
    generation !== undefined &&
    profile !== undefined &&
    (await announceCuaDaemonReady(
      incarnation,
      { endpoint: next.endpoint, generation, profile },
      remaining(deadline),
    ));
  if (!acked || stale()) return abandon(next, deps, "backend did not acknowledge the replacement");
  if (!(await activateCuaDaemon(incarnation)) || stale())
    return abandon(next, deps, "backend recovery channel closed");
  next.activated = true;
}

/**
 * Recovers an activated retiring daemon through the private backend channel. Concurrent triggers
 * share one attempt. Without a channel, or on any failure, the daemon stays retired.
 */
export function recoverRetiredCuaDaemon(
  previous: DaemonState,
  deps: CuaDaemonRecoveryDeps,
): Promise<void> {
  recovery ??= runRecovery(previous, deps)
    .catch((error: unknown) => {
      console.error(`[desktop] cua-driver recovery failed: ${String(error).slice(-512)}`);
    })
    .finally(() => {
      recovery = null;
    });
  return recovery;
}
