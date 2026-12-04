import { createTerminalHookClaudeTitleLookup } from "./terminalHookClaudeTitle.ts";

import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { TerminalHookCompletionDispatcher } from "./terminalHookControl.dispatch.ts";

it("forwards only current live completions with generation-scoped identity", async () => {
  const finished: Array<{
    threadId: string;
    terminalId: string;
    candidate: TerminalFinishedCandidate;
  }> = [];
  const dispatcher = new TerminalHookCompletionDispatcher(
    {
      finished: (threadId, terminalId, candidate) =>
        Effect.sync(() => void finished.push({ threadId, terminalId, candidate })),
    },
    () => 1234,
  );
  let current = true;
  const lease = dispatcher.bind({
    pane: "7",
    launch: "9",
    runtimeGeneration: "generation-1",
    threadId: "thread-a",
    terminalId: "pane-a",
    isCurrent: () => current,
  });
  const event = {
    pane: "7",
    launch: "9",
    snapshot: { revision: "4", status: "finished" as const },
    completedTurn: "3",
  };
  assert.isFalse(
    await lease.dispatch({
      pane: event.pane,
      launch: event.launch,
      snapshot: event.snapshot,
    }),
  );
  assert.isFalse(await lease.dispatch({ ...event, pane: "8" }));
  assert.isFalse(
    await lease.dispatch({
      pane: event.pane,
      launch: event.launch,
      snapshot: { revision: "5", status: "working" },
    }),
  );
  assert.isFalse(await lease.dispatch(event));
  current = false;
  assert.isFalse(await lease.dispatch(event));
  current = true;
  const currentEvent = { ...event, snapshot: { revision: "6", status: "finished" as const } };
  assert.isTrue(await lease.dispatch(currentEvent));
  assert.isFalse(await lease.dispatch(currentEvent));
  const replacementLease = dispatcher.bind({
    pane: "7",
    launch: "9",
    runtimeGeneration: "generation-2",
    threadId: "thread-b",
    terminalId: "pane-b",
    isCurrent: () => true,
  });
  assert.isFalse(
    await lease.dispatch({ ...currentEvent, snapshot: { revision: "7", status: "finished" } }),
  );
  assert.isTrue(
    await replacementLease.dispatch({
      ...currentEvent,
      snapshot: { revision: "1", status: "finished" },
    }),
  );
  lease.close();
  replacementLease.close();
  assert.equal(finished.length, 2);
  assert.equal(finished[0]?.threadId, "thread-a");
  assert.equal(finished[0]?.terminalId, "pane-a");
  assert.deepEqual(finished[0]?.candidate.agentCompletion, {
    runtimeGeneration: "generation-1",
    completionId: "9:3",
    proof: "turn",
  });
  assert.equal(finished[0]?.candidate.atMs, 1234);
  assert.equal(finished[1]?.candidate.agentCompletion?.runtimeGeneration, "generation-2");
});

it("adds the native title without exposing the provider session ID", async () => {
  const items: TerminalFinishedCandidate[] = [];
  const lookup = createTerminalHookClaudeTitleLookup(async () => ({
    customTitle: "Named fixture",
  }));
  const dispatcher = new TerminalHookCompletionDispatcher(
    { finished: (_thread, _pane, item) => Effect.sync(() => void items.push(item)) },
    () => 1,
    lookup,
  );
  const lease = dispatcher.bind({
    pane: "1",
    launch: "2",
    runtimeGeneration: "gen",
    threadId: "thread",
    terminalId: "pane",
    cwd: process.cwd(),
    isCurrent: () => true,
  });
  assert.isTrue(
    await lease.dispatch({
      pane: "1",
      launch: "2",
      snapshot: { revision: "1", status: "finished" },
      completedTurn: "1",
      claudeSessionId: "33333333-3333-4333-8333-333333333333",
    }),
  );
  assert.deepEqual(items[0]?.agentCompletion, {
    runtimeGeneration: "gen",
    completionId: "2:1",
    proof: "turn",
    title: "Named fixture",
  });
});

const update = (revision: string, status: "working" | "needs-approval") => ({
  pane: "1",
  launch: "2",
  snapshot: { revision, status },
});

it("forwards fenced snapshots to the status stream and clears it on close", async () => {
  const statuses: Array<unknown> = [];
  const dispatcher = new TerminalHookCompletionDispatcher(
    {
      finished: () => Effect.void,
      agentStatus: (_threadId, terminalId, status) =>
        Effect.sync(() => void statuses.push([terminalId, status])),
    },
    () => 1,
  );
  const lease = dispatcher.bind({
    pane: "1",
    launch: "2",
    runtimeGeneration: "g",
    threadId: "t",
    terminalId: "p",
    isCurrent: () => true,
  });
  await lease.dispatch(update("2", "working"));
  await lease.dispatch(update("1", "needs-approval"));
  await lease.dispatch(update("3", "needs-approval"));
  lease.close();
  lease.close();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepStrictEqual(statuses, [
    ["p", { runtimeGeneration: "g", revision: "2", state: "working" }],
    ["p", { runtimeGeneration: "g", revision: "3", state: "needs-approval" }],
    ["p", null],
  ]);
});
