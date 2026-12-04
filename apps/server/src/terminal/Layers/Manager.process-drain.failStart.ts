import * as Effect from "effect/Effect";

import type { PtyProcess } from "../Services/PTY.ts";
import { PtySpawnError, UnsafeSshTerminalReattachError } from "../Services/PTY.ts";
import { closeTerminalHookBinding } from "./Manager.agentHooks.ts";
import { findTerminalHostLimitError } from "./Manager.hostLimit.ts";
import { cleanupFailedTerminalObserver } from "./Manager.process-drain.stop.ts";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import { nextTerminalTimestamp } from "./Manager.session.timestamp.ts";
import type { TerminalSessionState } from "./Manager.types.ts";
import { ownedTerminalMayBeRetained } from "./OwnedPtyRuntime.owner.ts";
import { resolveOwnedPtyRuntime } from "./OwnedPtyRuntime.resolve.ts";

export const finishFailedTerminalStart = Effect.fn("finishFailedTerminalStart")(function* (input: {
  readonly ctx: ProcessLifecycleContext;
  readonly session: TerminalSessionState;
  readonly error: PtySpawnError;
  readonly ptyProcess: PtyProcess | null;
  readonly startKillEscalation: (
    process: PtyProcess,
    threadId: string,
    terminalId: string,
  ) => Effect.Effect<void>;
  readonly startedShell: string | null;
}) {
  const { ctx, session, error, ptyProcess, startKillEscalation, startedShell } = input;
  yield* closeTerminalHookBinding(session);
  session.unsafeSshTerminalReattach =
    error.cause instanceof UnsafeSshTerminalReattachError ? error.cause.reason : undefined;
  // A limit refusal created nothing; the open reports it as TerminalLimitError instead.
  session.hostLimitRefusal = findTerminalHostLimitError(error);
  session.host = undefined;
  session.recoveryModel?.dispose("launch-failed");
  yield* cleanupFailedTerminalObserver(ptyProcess, (process) =>
    startKillEscalation(process, session.threadId, session.terminalId),
  );

  // Only a durable owner that may still be live fences the pane; a launch that was
  // rolled back or never dispatched leaves nothing to recover, so Retry starts fresh.
  const ownedRuntime = resolveOwnedPtyRuntime(ctx.ptyAdapter, session.executionTargetId);
  const ownerMayBeRetained = ownedRuntime
    ? yield* ownedTerminalMayBeRetained(ownedRuntime, session.threadId, session.terminalId)
    : session.remoteOwnerRecoveryRequired === true;
  yield* ctx.modifyManagerState((state) => {
    session.status = "error";
    session.remoteOwnerRecoveryRequired = ownerMayBeRetained;
    session.pid = null;
    session.process = null;
    session.unsubscribeData = null;
    session.unsubscribeExit = null;
    session.hasRunningSubprocess = false;
    session.pendingProcessEvents = [];
    session.pendingProcessEventIndex = 0;
    session.processEventDrainRunning = false;
    session.updatedAt = nextTerminalTimestamp(session.updatedAt);
    return [undefined, state] as const;
  });

  yield* ctx.evictInactiveSessionsIfNeeded();
  const message = error.message;
  if (session.hostLimitRefusal) {
    yield* Effect.logInfo("terminal host refused a terminal at its live limit", {
      threadId: session.threadId,
      terminalId: session.terminalId,
    });
    return;
  }
  yield* ctx.publishEvent({
    type: "error",
    threadId: session.threadId,
    terminalId: session.terminalId,
    createdAt: session.updatedAt,
    runtimeGeneration: session.runtimeGeneration,
    message,
  });
  yield* Effect.logError("failed to start terminal", {
    threadId: session.threadId,
    terminalId: session.terminalId,
    error: message,
    ...(startedShell ? { shell: startedShell } : {}),
  });
});
