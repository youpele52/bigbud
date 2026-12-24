import * as Effect from "effect/Effect";
import type { TerminalActivityShape } from "../Services/TerminalActivity.ts";
import { createTerminalSubmitDetector } from "../activity/terminalSubmitDetector.ts";
import {
  TerminalWorkSignalReader,
  type TerminalShellMark,
} from "../activity/terminalWorkSignalReader.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

export type TerminalWorkSink = Pick<TerminalActivityShape, "submit" | "finished"> &
  Partial<Pick<TerminalActivityShape, "agentStatus">>;

/** Receives commands from tagged shell markers, with the folder of the prompt they ran at. */
export interface TerminalCommandHistorySink {
  readonly record: (
    session: TerminalSessionState,
    command: string,
    cwd: string | undefined,
  ) => Effect.Effect<void>;
}

/** What the tagged markers of the current runtime epoch told the server. */
export interface TerminalShellMarkState {
  /** A tagged bigbud marker was seen: screen-mode reports from clients are ignored. */
  readonly marked: boolean;
  /** The folder of the latest tagged prompt, when sent uncut. */
  readonly cwd: string | undefined;
}

interface SessionSignals {
  readonly epoch: number;
  readonly reader: TerminalWorkSignalReader;
  readonly submitted: (data: string) => boolean;
  /** Tagged marks parsed by the current `receive`, drained right after it. */
  readonly marks: TerminalShellMark[];
  cwd: string | undefined;
  /** When the process poll last saw a foreground subprocess start, for the fallback duration. */
  pollStartedAt: number | null;
}

/**
 * Per-session terminal work signals for every PTY, local or remote: Enter in client input,
 * OSC 133 / agent markers in output, and the process-poll fallback while no shell integration
 * marker has been seen. State is per runtime epoch, so a restart starts clean.
 */
export function makeTerminalWorkSignals(
  sink: TerminalWorkSink | undefined,
  now = Date.now,
  /** True while a structured launch owns completion for the pane; legacy markers then drop. */
  structuredOwnsCompletion: (session: TerminalSessionState) => boolean = () => false,
  commandHistory?: TerminalCommandHistorySink,
) {
  const states = new WeakMap<TerminalSessionState, SessionSignals>();
  const stateFor = (session: TerminalSessionState) => {
    const existing = states.get(session);
    if (existing && existing.epoch === session.runtimeEpoch) return existing;
    const marks: TerminalShellMark[] = [];
    const created: SessionSignals = {
      epoch: session.runtimeEpoch,
      reader: new TerminalWorkSignalReader(now, (mark) => marks.push(mark)),
      submitted: createTerminalSubmitDetector(),
      marks,
      cwd: undefined,
      pollStartedAt: null,
    };
    states.set(session, created);
    return created;
  };

  /** Applies drained prompt marks in order and returns the commands to record, if any. */
  function recordMarks(session: TerminalSessionState, state: SessionSignals) {
    const commands: Array<{ command: string; cwd: string | undefined }> = [];
    for (const mark of state.marks.splice(0)) {
      if (mark.kind === "prompt") state.cwd = mark.cwd;
      else commands.push({ command: mark.command, cwd: state.cwd });
    }
    const sink = commandHistory;
    return sink && commands.length > 0
      ? Effect.forEach(commands, ({ command, cwd }) => sink.record(session, command, cwd), {
          discard: true,
        })
      : undefined;
  }

  return {
    enabled: sink !== undefined,
    /** Tagged marker facts for one session's current epoch (nothing before any output). */
    shellMarks: (session: TerminalSessionState): TerminalShellMarkState => {
      const state = states.get(session);
      return state && state.epoch === session.runtimeEpoch
        ? { marked: state.reader.bigbudMarked, cwd: state.cwd }
        : { marked: false, cwd: undefined };
    },
    /** Client keystrokes only; bigbud's own writes never reach this. */
    input: (session: TerminalSessionState, data: string): Effect.Effect<void> =>
      sink && stateFor(session).submitted(data)
        ? sink.submit(session.threadId, session.terminalId, now())
        : Effect.void,
    /** Observes output (never modifies it); returns work to report, or nothing on the hot path. */
    output: (session: TerminalSessionState, data: string): Effect.Effect<void> | undefined => {
      if (!sink && !commandHistory) return undefined;
      const state = stateFor(session);
      const received = state.reader.receive(data);
      const recorded = state.marks.length > 0 ? recordMarks(session, state) : undefined;
      if (!sink) return recorded;
      const signals =
        received.some((signal) => signal.source === "agent-hook") &&
        structuredOwnsCompletion(session)
          ? received.filter((signal) => signal.source !== "agent-hook")
          : received;
      const finished =
        signals.length === 0
          ? undefined
          : Effect.forEach(
              signals,
              (signal) => sink.finished(session.threadId, session.terminalId, signal),
              { discard: true },
            );
      return finished && recorded ? Effect.andThen(finished, recorded) : (finished ?? recorded);
    },
    /** The poll's running→idle transition is the fallback for shells without OSC 133. */
    activity: (session: TerminalSessionState, running: boolean): Effect.Effect<void> => {
      if (!sink) return Effect.void;
      const state = stateFor(session);
      const at = now();
      if (running) {
        // A repeated "running" (foreground state known again) keeps the original start.
        state.pollStartedAt ??= at;
        return Effect.void;
      }
      const startedAt = state.pollStartedAt;
      state.pollStartedAt = null;
      if (startedAt === null || state.reader.shellIntegrationSeen) return Effect.void;
      return sink.finished(session.threadId, session.terminalId, {
        atMs: at,
        exitCode: null,
        durationMs: Math.max(0, at - startedAt),
        source: "process-poll",
      });
    },
  };
}

export type TerminalWorkSignals = ReturnType<typeof makeTerminalWorkSignals>;
