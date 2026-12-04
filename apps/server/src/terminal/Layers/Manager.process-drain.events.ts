import { hasUnconfirmedDirectShell } from "./Manager.shell.direct.policy";
import { Effect } from "effect";

import { retainTerminalHistory } from "./Manager.history.retention";
import { TerminalModeTracker } from "./TerminalModeTracker";
import { cleanupProcessHandles, type ProcessLifecycleContext } from "./Manager.process-lifecycle";
import type { PtyProcess } from "../Services/PTY";
import type { TerminalSessionState } from "./Manager.types";
import { nextTerminalTimestamp } from "./Manager.session.timestamp";
import { tagTerminalHostOutput } from "./Manager.hostScreen.ledger.ts";
import { terminalHostLostNotice } from "./Manager.hostLifecycle.ts";
import { closeTerminalHookBinding } from "./Manager.agentHooks.ts";

export function drainProcessEventsWith(
  ctx: ProcessLifecycleContext,
  clearKillFiber: (proc: PtyProcess | null) => Effect.Effect<void>,
  session: TerminalSessionState,
  expectedPid: number,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    while (true) {
      const action = yield* Effect.sync(() => {
        if (
          session.pid !== expectedPid ||
          !session.process ||
          (session.status !== "running" && session.status !== "error")
        ) {
          session.pendingProcessEvents = [];
          session.pendingProcessEventIndex = 0;
          session.processEventDrainRunning = false;
          return { type: "idle" } as const;
        }

        const nextEvent = session.pendingProcessEvents[session.pendingProcessEventIndex];
        if (!nextEvent) {
          session.pendingProcessEvents = [];
          session.pendingProcessEventIndex = 0;
          session.processEventDrainRunning = false;
          return { type: "idle" } as const;
        }

        session.pendingProcessEventIndex += 1;
        if (session.pendingProcessEventIndex >= session.pendingProcessEvents.length) {
          session.pendingProcessEvents = [];
          session.pendingProcessEventIndex = 0;
        }

        if (nextEvent.type === "output") {
          let combinedData = nextEvent.data;
          while (session.pendingProcessEventIndex < session.pendingProcessEvents.length) {
            const pendingEvent = session.pendingProcessEvents[session.pendingProcessEventIndex];
            if (!pendingEvent || pendingEvent.type !== "output") {
              break;
            }
            combinedData += pendingEvent.data;
            session.pendingProcessEventIndex += 1;
          }
          if (session.pendingProcessEventIndex >= session.pendingProcessEvents.length) {
            session.pendingProcessEvents = [];
            session.pendingProcessEventIndex = 0;
          }

          // Same cut as history: a snapshot's modes must match the output it covers.
          (session.modeTracker ??= new TerminalModeTracker()).receive(combinedData);
          const historyChanged = retainTerminalHistory(session, combinedData, ctx.historyLineLimit);
          session.updatedAt = nextTerminalTimestamp(session.updatedAt);

          return {
            type: "output",
            threadId: session.threadId,
            terminalId: session.terminalId,
            history: historyChanged ? session.history : null,
            data: combinedData,
            createdAt: session.updatedAt,
          } as const;
        }

        const process = session.process;
        // Only host sessions report why they ended; in-process snapshots stay unchanged.
        const hostLost = session.host !== undefined && process?.interruptionReason !== undefined;
        if (session.host) session.endedReason ??= hostLost ? "host-lost" : "exited";
        cleanupProcessHandles(session);
        session.process = null;
        session.pid = null;
        session.remoteShellPid = undefined;
        session.hasRunningSubprocess = false;
        session.activeAgentProvider = null;
        session.activeAgent = null;
        session.agentIdentityMisses = 0;
        session.status = "exited";
        // Local transport settlement is not owner release. Remove obsolete callback poison.
        if (hasUnconfirmedDirectShell(session)) session.restartPreparation = undefined;
        session.pendingHistoryControlSequence = "";
        session.pendingProcessEvents = [];
        session.pendingProcessEventIndex = 0;
        session.processEventDrainRunning = false;
        session.exitCode = Number.isInteger(nextEvent.event.exitCode)
          ? nextEvent.event.exitCode
          : null;
        session.exitSignal = Number.isInteger(nextEvent.event.signal)
          ? nextEvent.event.signal
          : null;
        session.updatedAt = nextTerminalTimestamp(session.updatedAt);

        return {
          type: "exit",
          process,
          threadId: session.threadId,
          terminalId: session.terminalId,
          exitCode: session.exitCode,
          exitSignal: session.exitSignal,
          createdAt: session.updatedAt,
          runtimeGeneration: session.runtimeGeneration,
          hostLost,
        } as const;
      });

      if (action.type === "idle") {
        return;
      }

      if (action.type === "output") {
        if (action.history !== null) {
          yield* ctx.queuePersist(action.threadId, action.terminalId, action.history);
        }
        const event = {
          type: "output" as const,
          threadId: action.threadId,
          terminalId: action.terminalId,
          data: action.data,
          createdAt: action.createdAt,
        };
        // Tagged with its offset so a screen subscriber can cut at the snapshot's sequence.
        const ledger = session.host?.ledger;
        if (ledger) tagTerminalHostOutput(event, ledger.notePublished(event.data.length));
        yield* ctx.publishEvent(event);
        continue;
      }

      yield* closeTerminalHookBinding(session);
      yield* clearKillFiber(action.process);
      yield* ctx.publishEvent({
        type: "exited",
        threadId: action.threadId,
        terminalId: action.terminalId,
        exitCode: action.exitCode,
        exitSignal: action.exitSignal,
        createdAt: action.createdAt,
        runtimeGeneration: action.runtimeGeneration,
      });
      if (action.hostLost && ctx.hostHub)
        yield* ctx.hostHub.publishNotice(terminalHostLostNotice(session));
      ctx.hostHub?.refreshInventory();
      yield* ctx.evictInactiveSessionsIfNeeded();
      return;
    }
  }).pipe(Effect.withSpan("terminal.drainProcessEvents"));
}
