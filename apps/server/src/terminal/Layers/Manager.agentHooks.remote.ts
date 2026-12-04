import { TerminalAgentStatusState } from "@bigbud/contracts/workspace/terminal.activity.ts";
import * as Schema from "effect/Schema";
import { STRUCTURED_MARKER_GRACE_MS } from "../agentHooks/terminalHookControl.protocol.ts";
import type { PtyProcess } from "../Services/PTY";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

const isState = Schema.is(TerminalAgentStatusState);
const MAX_COMPLETION_IDS = 256;
const ownership = new WeakMap<
  TerminalSessionState,
  {
    readonly epoch: number;
    readonly generation: string;
    readonly process: PtyProcess;
    readonly until: number;
  }
>();

export function remoteHookOwnsCompletion(session: TerminalSessionState, now = Date.now()): boolean {
  const owner = ownership.get(session);
  return (
    !!owner &&
    owner.process === session.process &&
    owner.epoch === session.runtimeEpoch &&
    owner.generation === session.runtimeGeneration &&
    owner.until > now
  );
}

/**
 * Remote hosts run provider hooks beside the PTY and send reduced status on the PTY's own
 * stream. Route it for this exact pane generation into the same status and completion path as
 * local hooks; a stale generation or a duplicate completion is dropped.
 */
export function attachRemoteAgentStatus(
  ctx: ProcessLifecycleContext,
  session: TerminalSessionState,
  process: PtyProcess,
  runtimeEpoch: number,
): void {
  const sink = ctx.workSink;
  if (!sink?.agentStatus || !process.onAgentStatus) return;
  const { threadId, terminalId, runtimeGeneration } = session;
  const isCurrent = () =>
    session.runtimeGeneration === runtimeGeneration &&
    session.runtimeEpoch === runtimeEpoch &&
    session.process === process;
  const completed = new Set<string>();
  let published = false;
  const unsubscribe = process.onAgentStatus((status) => {
    if (!isCurrent() || !isState(status.state)) return;
    published = true;
    ownership.set(session, {
      epoch: runtimeEpoch,
      generation: runtimeGeneration,
      process,
      until: ["finished", "error", "unknown"].includes(status.state)
        ? Date.now() + STRUCTURED_MARKER_GRACE_MS
        : Infinity,
    });
    ctx.runFork(
      sink.agentStatus!(threadId, terminalId, {
        runtimeGeneration,
        revision: String(status.revision),
        state: status.state,
      }),
    );
    if (status.completedTurn <= 0) return;
    const completionId = `${status.launch}:${status.completedTurn}`;
    if (completed.has(completionId)) return;
    completed.add(completionId);
    if (completed.size > MAX_COMPLETION_IDS) completed.delete(completed.values().next().value!);
    ctx.runFork(
      sink.finished(threadId, terminalId, {
        atMs: Date.now(),
        exitCode: null,
        durationMs: null,
        source: "agent-hook",
        agentCompletion: { runtimeGeneration, completionId, proof: "turn" },
      }),
    );
  });
  const previousClose = session.terminalHookClose;
  session.terminalHookClose = async () => {
    unsubscribe();
    const owner = ownership.get(session);
    if (
      published &&
      owner?.process === process &&
      owner.epoch === runtimeEpoch &&
      owner.generation === runtimeGeneration
    ) {
      ownership.delete(session);
      ctx.runFork(sink.agentStatus!(threadId, terminalId, null));
    }
    await previousClose?.();
  };
}
