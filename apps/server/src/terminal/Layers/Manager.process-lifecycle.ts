import type { TerminalManagerOptions } from "./Manager.types.ts";
import type { TerminalWorkSignals } from "./Manager.workSignals.ts";
import type { TerminalHostHub } from "./Manager.host.types.ts";
import { terminalHostSnapshotFields } from "./Manager.hostLifecycle.ts";
import { type TerminalSessionSnapshot } from "@bigbud/contracts";
import type { DirectShellLaunchOwnerStore } from "./DirectShellLaunch.owner";
import type { TerminalExecutionTargetError } from "@bigbud/contracts/workspace/terminal.ts";
import { type TerminalEvent } from "@bigbud/contracts";
import { type TerminalAgentDetector } from "./Manager.agentDetection";
import { TerminalModeTracker } from "./TerminalModeTracker";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import { isWslTerminalTargetId } from "@bigbud/shared/terminalExecutionTarget";
import type { RemoteTerminalProcessInspector } from "./Manager.remote-inspection.ts";

import { type PtyAdapterShape, type PtyProcess } from "../Services/PTY";
import { TerminalProcessSignalError, type TerminalSubprocessCheckError } from "./Manager.shell";
import {
  type PendingProcessEvent,
  type TerminalManagerState,
  type TerminalSessionState,
  type TerminalStartInput,
} from "./Manager.types";

// ---------------------------------------------------------------------------
// Context passed in from the factory
// ---------------------------------------------------------------------------

export interface ProcessLifecycleContext {
  modifyManagerState: <A>(
    f: (state: TerminalManagerState) => readonly [A, TerminalManagerState],
  ) => Effect.Effect<A>;
  readManagerState: Effect.Effect<TerminalManagerState>;
  refreshIdleWork?: Effect.Effect<void>;
  refreshThreadIdleWork?: (threadId: string) => Effect.Effect<void>;
  publishEvent: (event: TerminalEvent) => Effect.Effect<void>;
  queuePtyOutput: (
    session: TerminalSessionState,
    expectedPid: number,
    data: string,
  ) => Effect.Effect<void>;
  flushPtyOutput: (threadId: string, terminalId: string) => Effect.Effect<void>;
  evictInactiveSessionsIfNeeded: () => Effect.Effect<void>;
  queuePersist: (threadId: string, terminalId: string, history: string) => Effect.Effect<void>;
  processKillGraceMs: number;
  historyLineLimit: number;
  workerScope: Scope.Closeable;
  runFork: <A, E>(effect: Effect.Effect<A, E, never>) => Fiber.Fiber<A, E>;
  // subprocessChecker may fail with TerminalSubprocessCheckError; errors are handled internally
  subprocessChecker: (pid: number) => Effect.Effect<boolean, TerminalSubprocessCheckError>;
  agentDetector: TerminalAgentDetector;
  remoteProcessInspector?: RemoteTerminalProcessInspector;
  subprocessPollIntervalMs: number;
  shellResolver: () => string;
  ptyAdapter: PtyAdapterShape;
  directShellOwners?: DirectShellLaunchOwnerStore | undefined;
  workSignals?: TerminalWorkSignals | undefined;
  /** Remote agent-hook status and completions are delivered here, like local hooks. */
  workSink?: TerminalManagerOptions["workSink"];
  shellIntegrationEnv?: TerminalManagerOptions["shellIntegrationEnv"];
  remoteAgentHookFiles?: TerminalManagerOptions["remoteAgentHookFiles"];
  remoteShellIntegrationFiles?: TerminalManagerOptions["remoteShellIntegrationFiles"];
  terminalHookLifecycle?: TerminalManagerOptions["terminalHookLifecycle"];
  /** Host-backed session hooks (plan S3); absent in tests that build a bare context. */
  hostHub?: TerminalHostHub | undefined;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for use in Manager.process.ts cleanup finalizer)
// ---------------------------------------------------------------------------

export function cleanupProcessHandles(session: TerminalSessionState): void {
  session.recoveryModel?.dispose("process-retired");
  session.unsubscribeData?.();
  session.unsubscribeData = null;
  session.unsubscribeExit?.();
  session.unsubscribeExit = null;
  session.unsubscribeError?.();
  session.unsubscribeError = null;
}

export function enqueueProcessEvent(
  session: TerminalSessionState,
  expectedPid: number,
  event: PendingProcessEvent,
): boolean {
  if (
    !session.process ||
    (session.status !== "running" && session.status !== "error") ||
    session.pid !== expectedPid
  ) {
    return false;
  }

  session.pendingProcessEvents.push(event);
  if (session.processEventDrainRunning) {
    return false;
  }

  session.processEventDrainRunning = true;
  return true;
}

export function snapshot(session: TerminalSessionState): TerminalSessionSnapshot {
  return {
    ...(session.wslIdentity ? { wslIdentity: session.wslIdentity } : {}),
    ...(session.shellLaunchIdentity ? { shellLaunchIdentity: session.shellLaunchIdentity } : {}),
    ...(session.shellUnconfirmedLaunch
      ? { shellUnconfirmedLaunch: session.shellUnconfirmedLaunch }
      : {}),
    ...(session.status === "running" &&
    (session.transportOutcome ?? session.process?.transportOutcome)
      ? { transportOutcome: session.transportOutcome ?? session.process?.transportOutcome }
      : {}),
    ...(session.recoveryReplacement ? { recoveryReplacement: session.recoveryReplacement } : {}),
    threadId: session.threadId,
    terminalId: session.terminalId,
    executionTargetId: session.executionTargetId,
    dropPathMode: session.dropPathMode,
    cwd: session.cwd,
    worktreePath: session.worktreePath,
    runtimeEnv: { ...session.runtimeEnv },
    ...(session.directoryFallback ? { directoryFallback: session.directoryFallback } : {}),
    status: session.status,
    pid: session.pid,
    runtimeGeneration: session.runtimeGeneration,
    ...(isWslTerminalTargetId(session.executionTargetId)
      ? {}
      : {
          activeAgentProvider: session.activeAgentProvider,
          activeAgent: session.activeAgent ?? null,
        }),
    history: session.history + session.pendingHistoryControlSequence,
    ...(session.historyTruncated ? { historyTruncated: true } : {}),
    ...(session.historyUnavailable ? { historyUnavailable: true } : {}),
    ...(session.historyTrimmed ? { historyTrimmed: true } : {}),
    ...(session.historyTruncated || session.historyUnavailable
      ? { liveModes: (session.modeTracker ?? new TerminalModeTracker()).snapshot() }
      : {}),
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    updatedAt: session.updatedAt,
    ...terminalHostSnapshotFields(session),
  };
}

// ---------------------------------------------------------------------------
// Kill fiber management (exported *With helpers used by Manager.process-drain)
// ---------------------------------------------------------------------------

export function clearKillFiberWith(
  modifyManagerState: ProcessLifecycleContext["modifyManagerState"],
  proc: PtyProcess | null,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (!proc) return;
    const fiber: Option.Option<Fiber.Fiber<void, never>> = yield* modifyManagerState<
      Option.Option<Fiber.Fiber<void, never>>
    >((state) => {
      const existing: Option.Option<Fiber.Fiber<void, never>> = Option.fromNullishOr(
        state.killFibers.get(proc),
      );
      if (Option.isNone(existing)) {
        return [Option.none<Fiber.Fiber<void, never>>(), state] as const;
      }
      const killFibers = new Map(state.killFibers);
      killFibers.delete(proc);
      return [existing, { ...state, killFibers }] as const;
    });
    if (Option.isSome(fiber)) {
      yield* Fiber.interrupt(fiber.value).pipe(Effect.ignore);
    }
  }).pipe(Effect.withSpan("terminal.clearKillFiber"));
}

export function registerKillFiberWith(
  modifyManagerState: ProcessLifecycleContext["modifyManagerState"],
  proc: PtyProcess,
  fiber: Fiber.Fiber<void, never>,
): Effect.Effect<void> {
  return modifyManagerState((state) => {
    const killFibers = new Map(state.killFibers);
    killFibers.set(proc, fiber);
    return [undefined, { ...state, killFibers }] as const;
  }).pipe(Effect.withSpan("terminal.registerKillFiber"));
}

export function runKillEscalationWith(
  processKillGraceMs: number,
  proc: PtyProcess,
  threadId: string,
  terminalId: string,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const terminated = yield* Effect.try({
      try: () => proc.kill("SIGTERM"),
      catch: (cause) =>
        new TerminalProcessSignalError({
          message: "Failed to send SIGTERM to terminal process.",
          cause,
          signal: "SIGTERM",
        }),
    }).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("failed to kill terminal process", {
          threadId,
          terminalId,
          signal: "SIGTERM",
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );
    if (!terminated) {
      return;
    }

    yield* Effect.sleep(processKillGraceMs);

    yield* Effect.try({
      try: () => proc.kill("SIGKILL"),
      catch: (cause) =>
        new TerminalProcessSignalError({
          message: "Failed to send SIGKILL to terminal process.",
          cause,
          signal: "SIGKILL",
        }),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("failed to force-kill terminal process", {
          threadId,
          terminalId,
          signal: "SIGKILL",
          error: error.message,
        }),
      ),
    );
  }).pipe(Effect.withSpan("terminal.runKillEscalation"));
}

// ---------------------------------------------------------------------------
// Exported function type aliases (consumed by Manager.process-drain)
// ---------------------------------------------------------------------------

export interface ProcessLifecycleFns {
  clearKillFiber: (proc: PtyProcess | null) => Effect.Effect<void>;
  runKillEscalation: (
    proc: PtyProcess,
    threadId: string,
    terminalId: string,
  ) => Effect.Effect<void>;
  stopProcess: (session: TerminalSessionState) => Effect.Effect<void, TerminalExecutionTargetError>;
  startSession: (
    session: TerminalSessionState,
    input: TerminalStartInput,
    eventType: "started" | "restarted",
  ) => Effect.Effect<void, TerminalExecutionTargetError>;
  pollSubprocessActivity: () => Effect.Effect<void>;
}
