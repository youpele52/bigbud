import type { BackendManagerDeps } from "./backendManager.types";
import {
  ensureDesktopMobileGateway,
  stopDesktopMobileGateway,
  stopDesktopMobileGatewayAndWait,
} from "./mobileGatewayOwner";
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import { attachOwnershipHandoff, isOwnershipHandedOff } from "./ownershipHandoff";
import { recordOwnershipLaunch, getOwnershipLaunch } from "./ownershipRecovery.launch";
import { recordOwnershipRecovery } from "./backendStartupState";
import { app } from "electron";
import {
  captureBackendOutput,
  writeBackendLifecycleEvent,
  writeBackendSessionBoundary,
} from "../logging/logging";
import {
  resolveBackendCwd,
  resolveBackendEntry,
  resolveBackendLauncherPath,
  resolveBackendNodeExecutable,
  resolvePackagedBundledAgentsDir,
  resolvePackagedBundledSkillsDir,
  resolvePackagedOpencodeBinaryDir,
  resolvePackagedWorkspaceAgentBinary,
  resolvePackagedSshOwnerBinary,
  resolvePackagedDesktopSupervisorBinary,
} from "../env/pathResolver";
import { readPersistedBackendObservabilitySettings } from "../logging/logging";
import { killBackendProcess } from "./backendProcess";
import {
  BACKEND_STOP_WAIT_TIMEOUT_MS,
  stopBackendChild,
  stopBackendChildAndWait,
} from "./backendShutdown";
import { beginBackendStartup, recordBackendStartupFailure } from "./backendStartupState";
import {
  ensureBackendModulesPath,
  reportBackendModulesStartupFailure,
} from "./backendModulesStartup";
import { listenForBackendStartupStatus } from "./backendStartupStatusPipe";
import { buildBackendChildEnvironment } from "./backendEnv";
import { createBackendStartupDiagnostics } from "./backendStartupDiagnostics";
import { resolveComputerUseRuntimeEnv } from "./backendRuntimeEnv";
import * as ProcessQuiescence from "./installedProcessQuiescence";
import {
  revokeSystemMonitorAgentToken,
  rotateSystemMonitorAgentToken,
} from "../system-monitor/agentBridge";
import { resolveBackendStartWhenAllowed } from "./backendStartGuard";
import { attachBackendChildLifecycle } from "./backendManager.child";
import { captureBackendStderr, logBackendOutputPipeErrors } from "./backendManager.output";
import {
  buildBackendBootstrapEnvelope,
  consumeBackendStartReason,
  hasPendingBackendStartReason,
  markNextBackendStartReason,
  takeComputerUseOwnerAccess,
} from "./backendBootstrapEnvelope";
import { clearTransferGrantKey, rotateTransferGrantKey } from "../transfer/transferGrantKey";
import {
  asLifecycleHintStream,
  attachBackendLifecycleHintPipe,
  BACKEND_LIFECYCLE_HINT_STDIO_INDEX,
  detachBackendLifecycleHintPipe,
} from "./backendLifecycleHintPipe";
export let backendProcess: ChildProcess.ChildProcess | null = null;
export let backendPort = 0;
export let backendAuthToken = "";
export let backendWsUrl = "";
export let backendHost = "";
export let restartAttempt = 0;
export let restartTimer: ReturnType<typeof setTimeout> | null = null;
let backendStartPending = false;
const expectedBackendExitChildren = new WeakSet<ChildProcess.ChildProcess>();
const swallowPipeError = () => {};

let _deps: BackendManagerDeps | null = null;
export function initBackendManager(deps: BackendManagerDeps): void {
  _deps = deps;
  backendPort = 0;
  backendAuthToken = "";
  backendWsUrl = "";
  backendHost = "";
  restartAttempt = 0;
  restartTimer = null;
}
function logBackendBoundary(phase: "START" | "END", details: string): void {
  if (!_deps) return;
  writeBackendSessionBoundary(phase, details, _deps.getBackendLogSink(), _deps.runId);
}
function logBackendLifecycle(event: string, details: string): void {
  if (!_deps) return;
  writeBackendLifecycleEvent(event, details, _deps.getBackendLogSink(), _deps.runId);
}
export function setBackendConnectionInfo(opts: {
  port: number;
  authToken: string;
  wsUrl: string;
  host: string;
}): void {
  backendPort = opts.port;
  backendAuthToken = opts.authToken;
  backendWsUrl = opts.wsUrl;
  backendHost = opts.host;
}
export function scheduleBackendRestart(reason: string): void {
  if (!_deps) return;
  if (
    _deps.getIsQuitting() ||
    isOwnershipHandedOff() ||
    ProcessQuiescence.isInstalledProcessQuiescing() ||
    restartTimer
  )
    return;
  // The replacement must treat the dead process's unsettled turns as outcome unknown. A
  // resume-probe restart has already recorded the more specific reason for the same start.
  if (!hasPendingBackendStartReason()) markNextBackendStartReason("unexpected-exit-restart");
  const delayMs = Math.min(500 * 2 ** restartAttempt, 10_000);
  restartAttempt += 1;
  logBackendLifecycle(
    "restart_scheduled",
    `attempt=${restartAttempt} delayMs=${delayMs} reason=${reason}`,
  );
  console.error(`[desktop] backend exited unexpectedly (${reason}); restarting in ${delayMs}ms`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    void startBackend();
  }, delayMs);
}
export async function startBackend(): Promise<void> {
  if (!_deps) return;
  if (
    _deps.getIsQuitting() ||
    isOwnershipHandedOff() ||
    ProcessQuiescence.isInstalledProcessQuiescing() ||
    backendProcess ||
    backendStartPending
  )
    return;
  const backendModulesFailure = ensureBackendModulesPath();
  if (backendModulesFailure)
    return reportBackendModulesStartupFailure(backendModulesFailure, logBackendLifecycle);
  backendStartPending = true;
  let computerUseRuntimeEnv: NodeJS.ProcessEnv | undefined;
  try {
    computerUseRuntimeEnv = await resolveBackendStartWhenAllowed(async () => {
      const env = await resolveComputerUseRuntimeEnv(
        _deps!.cuaDriverBaseDir,
        _deps!.cuaDriverHostBundleId,
      );
      if (!_deps!.getIsQuitting() && !isOwnershipHandedOff()) await ensureDesktopMobileGateway();
      return env;
    });
  } finally {
    backendStartPending = false;
  }
  if (
    !computerUseRuntimeEnv ||
    isOwnershipHandedOff() ||
    _deps.getIsQuitting() ||
    ProcessQuiescence.isInstalledProcessQuiescing() ||
    backendProcess
  )
    return;
  const startupGeneration = beginBackendStartup();
  logBackendLifecycle("startup_requested", `generation=${startupGeneration}`);
  const backendObservabilitySettings = readPersistedBackendObservabilitySettings(
    _deps.serverSettingsPath,
  );
  const backendEntry = resolveBackendEntry(_deps.rootDir);
  if (!FS.existsSync(backendEntry)) {
    logBackendLifecycle(
      "server_entry_missing",
      `generation=${startupGeneration} entry=${backendEntry}`,
    );
    recordBackendStartupFailure(
      startupGeneration,
      "server_entry_missing",
      createBackendStartupDiagnostics({ category: "bootstrap" }),
    );
    scheduleBackendRestart(`missing server entry at ${backendEntry}`);
    return;
  }
  const backendLogSink = _deps.getBackendLogSink();
  const captureBackendLogs = backendLogSink !== null;
  const packagedOpencodeBinDir = resolvePackagedOpencodeBinaryDir();
  const packagedBundledSkillsDir = resolvePackagedBundledSkillsDir();
  const packagedBundledAgentsDir = resolvePackagedBundledAgentsDir();
  const packagedWorkspaceAgentBinary = resolvePackagedWorkspaceAgentBinary();
  const packagedDesktopSupervisorBinary = resolvePackagedDesktopSupervisorBinary();
  const backendLauncherPath = resolveBackendLauncherPath();
  const backendNodeExecutable = resolveBackendNodeExecutable(backendLauncherPath);
  const monitorAgentAccess = rotateSystemMonitorAgentToken();
  const transferGrantKeyForStart = rotateTransferGrantKey();
  let child: ChildProcess.ChildProcess;
  try {
    child = ChildProcess.spawn(backendLauncherPath, [backendEntry, "--bootstrap-fd", "3"], {
      cwd: resolveBackendCwd(_deps.rootDir),
      env: recordOwnershipLaunch({
        generation: startupGeneration,
        baseDir: _deps.baseDir,
        cwd: resolveBackendCwd(_deps.rootDir),
        launcher: backendLauncherPath,
        entry: backendEntry,
        inspector:
          packagedDesktopSupervisorBinary ??
          (!app.isPackaged ? `${_deps.rootDir}/target/debug/bigbud-desktop-supervisor` : null),
        env: buildBackendChildEnvironment({
          packagedOpencodeBinDir,
          packagedBundledSkillsDir,
          packagedBundledAgentsDir,
          packagedWorkspaceAgentBinary,
          packagedSshOwnerBinary: resolvePackagedSshOwnerBinary(),
          packagedDesktopSupervisorBinary,
          computerUseRuntimeEnv,
          backendNodeExecutable,
          isPackaged: app.isPackaged,
          backendMaxOldSpaceMb: _deps.backendMaxOldSpaceMb,
        }),
      }),
      // fd 3 bootstrap (main to server, once), fd 4 startup status (server to
      // main), fd 5 lifecycle hints; fd 6 handoff requests and fd 7 quiescence acknowledgments.
      stdio: captureBackendLogs
        ? ["ignore", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe"]
        : ["ignore", "inherit", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe"],
    });
  } catch (error) {
    clearTransferGrantKey();
    revokeSystemMonitorAgentToken();
    logBackendLifecycle(
      "child_spawn_threw",
      `generation=${startupGeneration} error=${String(error)}`,
    );
    recordBackendStartupFailure(
      startupGeneration,
      "child_spawn_failed",
      createBackendStartupDiagnostics({ category: "process", errorMessage: String(error) }),
    );
    scheduleBackendRestart("backend child spawn failed");
    return;
  }
  logBackendLifecycle(
    "child_spawned",
    `generation=${startupGeneration} pid=${child.pid ?? "unknown"} launcher=${backendLauncherPath} entry=${backendEntry}`,
  );
  logBackendOutputPipeErrors(child, startupGeneration, logBackendLifecycle, swallowPipeError);
  const statusStream = child.stdio[4];
  if (statusStream && "on" in statusStream) {
    statusStream.on("error", (error) => {
      logBackendLifecycle("fd4_error", `generation=${startupGeneration} error=${error.message}`);
      swallowPipeError();
    });
    listenForBackendStartupStatus(
      statusStream as import("node:stream").Readable,
      startupGeneration,
      (detail) =>
        logBackendLifecycle("fd4_invalid_record", `generation=${startupGeneration} ${detail}`),
      () => {
        restartAttempt = 0;
      },
    );
  }
  const getStderrTail = captureBackendStderr(
    child.stderr,
    startupGeneration,
    _deps.isDevelopmentDiagnostics,
  );
  const hintStream = asLifecycleHintStream(
    (child.stdio as ReadonlyArray<unknown>)[BACKEND_LIFECYCLE_HINT_STDIO_INDEX],
  );
  const bootstrapStream = child.stdio[3];
  if (bootstrapStream && "write" in bootstrapStream) {
    bootstrapStream.on("error", (error) => {
      logBackendLifecycle(
        "bootstrap_fd3_error",
        `generation=${startupGeneration} error=${error.message}`,
      );
      swallowPipeError();
    });
    bootstrapStream.write(
      buildBackendBootstrapEnvelope({
        port: backendPort,
        host: backendHost,
        t3Home: _deps.baseDir,
        authToken: backendAuthToken,
        transferGrantKey: transferGrantKeyForStart,
        systemMonitorAgentAccess: monitorAgentAccess,
        computerUseOwner: takeComputerUseOwnerAccess(_deps.getComputerUseOwnerAccess),
        otlpTracesUrl: backendObservabilitySettings.otlpTracesUrl,
        otlpMetricsUrl: backendObservabilitySettings.otlpMetricsUrl,
        startReason: consumeBackendStartReason(),
        // The server reads fd 5 only when the envelope announces it.
        lifecycleHintFd: hintStream ? BACKEND_LIFECYCLE_HINT_STDIO_INDEX : null,
        ownershipHandoff: process.platform === "darwin" || process.platform === "linux",
      }),
    );
    bootstrapStream.end();
  } else {
    clearTransferGrantKey();
    revokeSystemMonitorAgentToken();
    logBackendLifecycle("bootstrap_pipe_missing", `generation=${startupGeneration}`);
    recordBackendStartupFailure(
      startupGeneration,
      "bootstrap_failed",
      createBackendStartupDiagnostics({ category: "bootstrap" }),
    );
    killBackendProcess(child);
    scheduleBackendRestart("missing desktop bootstrap pipe");
    return;
  }
  backendProcess = child;
  attachOwnershipHandoff(
    child,
    getOwnershipLaunch()!.stateDir,
    async () => {
      expectedBackendExitChildren.add(child);
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      recordOwnershipRecovery(startupGeneration, { phase: "yielded" });
      await stopDesktopMobileGatewayAndWait();
    },
    () =>
      backendProcess === child &&
      !_deps?.getIsQuitting() &&
      !ProcessQuiescence.isInstalledProcessQuiescing(),
  );
  const hintPipe = hintStream
    ? attachBackendLifecycleHintPipe(hintStream, {
        platform: process.platform,
        log: (event, details) =>
          logBackendLifecycle(event, `generation=${startupGeneration} ${details}`),
      })
    : undefined;
  let backendSessionClosed = false;
  const closeBackendSession = (details: string) => {
    if (backendSessionClosed) return;
    backendSessionClosed = true;
    logBackendBoundary("END", details);
  };
  logBackendBoundary(
    "START",
    `pid=${child.pid ?? "unknown"} port=${backendPort} cwd=${resolveBackendCwd(_deps.rootDir)} exec=${backendLauncherPath}`,
  );
  captureBackendOutput(child, backendLogSink);
  attachBackendChildLifecycle(child, {
    generation: startupGeneration,
    isDevelopmentDiagnostics: _deps.isDevelopmentDiagnostics,
    getIsQuitting: _deps.getIsQuitting,
    getStderrTail,
    isExpectedExit: () => expectedBackendExitChildren.has(child),
    onDisconnected: () => {
      if (hintPipe) detachBackendLifecycleHintPipe(hintPipe);
      if (backendProcess === child) {
        clearTransferGrantKey();
        revokeSystemMonitorAgentToken();
        backendProcess = null;
      }
    },
    closeSession: closeBackendSession,
    logLifecycle: logBackendLifecycle,
    scheduleRestart: scheduleBackendRestart,
  });
}
/** Restarts a backend that stopped serving; an unexpected exit reuses the restart path. */
export function restartUnresponsiveBackend(reason: string): void {
  if (!_deps || _deps.getIsQuitting() || isOwnershipHandedOff()) return;
  const child = backendProcess;
  logBackendLifecycle("restart_unresponsive", `pid=${child?.pid ?? "none"} reason=${reason}`);
  // The replacement backend must treat unsettled turns as outcome unknown.
  markNextBackendStartReason("resume-probe-restart");
  if (child) killBackendProcess(child);
  else scheduleBackendRestart(reason);
}
export function stopBackend(): void {
  clearTransferGrantKey();
  stopDesktopMobileGateway();
  revokeSystemMonitorAgentToken();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  const child = backendProcess;
  backendProcess = null;
  if (!child) return;
  stopBackendChild(child, expectedBackendExitChildren);
}

export async function stopBackendAndWaitForExit(
  timeoutMs = BACKEND_STOP_WAIT_TIMEOUT_MS,
): Promise<void> {
  clearTransferGrantKey();
  revokeSystemMonitorAgentToken();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  try {
    await ProcessQuiescence.waitForInstalledProcessStarts();
    const child = backendProcess;
    if (!child) return;
    await stopBackendChildAndWait(child, expectedBackendExitChildren, timeoutMs);
    if (backendProcess === child) backendProcess = null;
  } finally {
    await stopDesktopMobileGatewayAndWait();
  }
}
