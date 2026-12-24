import { TERMINAL_AGENT_DONE_MARKER } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { expect, it } from "vitest";
import { Effect } from "effect";
import type { PtyAgentStatus, PtyProcess } from "../Services/PTY";
import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { attachRemoteAgentStatus, remoteHookOwnsCompletion } from "./Manager.agentHooks.remote.ts";
import { makeTerminalWorkSignals } from "./Manager.workSignals.ts";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

const ignore = (_status: PtyAgentStatus) => undefined;
const status = (revision: number, state: string, completedTurn = 0) => ({
  launch: 4,
  revision,
  state,
  completedTurn,
  provider: "claude",
});

it("routes remote hook status for the current pane generation and completes once", async () => {
  let emit: (status: PtyAgentStatus) => void = ignore;
  const process = {
    onAgentStatus: (listener: (status: PtyAgentStatus) => void) => {
      emit = listener;
      return () => {
        emit = ignore;
      };
    },
  } as unknown as PtyProcess;
  const statuses: unknown[] = [];
  const finished: TerminalFinishedCandidate[] = [];
  const ctx = {
    runFork: (effect: Effect.Effect<unknown>) => Effect.runFork(effect),
    workSink: {
      submit: () => Effect.void,
      finished: (_t: string, _p: string, item: TerminalFinishedCandidate) =>
        Effect.sync(() => void finished.push(item)),
      agentStatus: (_t: string, _p: string, status: unknown) =>
        Effect.sync(() => void statuses.push(status)),
    },
  } as unknown as ProcessLifecycleContext;
  const session = {
    threadId: "t",
    terminalId: "p",
    runtimeGeneration: "g1",
    runtimeEpoch: 1,
    process,
  } as unknown as TerminalSessionState;
  attachRemoteAgentStatus(ctx, session, process, 1);
  emit(status(1, "working"));
  emit(status(2, "needs-approval"));
  emit(status(3, "bogus"));
  emit(status(3, "needs-input"));
  emit(status(4, "finished", 1));
  emit(status(5, "finished", 1));
  (session as { runtimeGeneration: string }).runtimeGeneration = "g2";
  emit(status(6, "working"));
  await Promise.resolve();
  expect(statuses).toEqual([
    { runtimeGeneration: "g1", revision: "1", state: "working" },
    { runtimeGeneration: "g1", revision: "2", state: "needs-approval" },
    { runtimeGeneration: "g1", revision: "3", state: "needs-input" },
    { runtimeGeneration: "g1", revision: "4", state: "finished" },
    { runtimeGeneration: "g1", revision: "5", state: "finished" },
  ]);
  expect(finished.map((item) => item.agentCompletion)).toEqual([
    { runtimeGeneration: "g1", completionId: "4:1", proof: "turn" },
  ]);
  await session.terminalHookClose?.();
  await Promise.resolve();
  expect(statuses.at(-1)).toBeNull();
});

// No relay and an active relay are covered through the Direct SSH spawn path in
// localTerminalHost.directSsh.owner.hooks.test.ts; this is the connected-but-silent relay.
it("keeps the manual completion marker until a connected relay first reports", async () => {
  const finished: TerminalFinishedCandidate[] = [];
  const sink = {
    submit: () => Effect.void,
    finished: (_t: string, _p: string, item: TerminalFinishedCandidate) =>
      Effect.sync(() => void finished.push(item)),
    agentStatus: () => Effect.void,
  };
  let emit: (status: PtyAgentStatus) => void = ignore;
  const process = {
    onAgentStatus: (listener: (status: PtyAgentStatus) => void) => {
      emit = listener;
      return () => undefined;
    },
  } as unknown as PtyProcess;
  const session = {
    threadId: "t",
    terminalId: "p",
    runtimeGeneration: "g1",
    runtimeEpoch: 1,
    process,
  } as unknown as TerminalSessionState;
  attachRemoteAgentStatus(
    {
      runFork: (effect: Effect.Effect<unknown>) => Effect.runFork(effect),
      workSink: sink,
    } as unknown as ProcessLifecycleContext,
    session,
    process,
    1,
  );
  const signals = makeTerminalWorkSignals(
    sink,
    () => 1_000,
    (s) => remoteHookOwnsCompletion(s),
  );
  const marker = () =>
    Effect.runPromise(signals.output(session, TERMINAL_AGENT_DONE_MARKER) ?? Effect.void);

  await marker();
  expect(finished.map((item) => item.source)).toEqual(["agent-hook"]);
  emit(status(1, "working"));
  await marker();
  expect(finished).toHaveLength(1);
});
