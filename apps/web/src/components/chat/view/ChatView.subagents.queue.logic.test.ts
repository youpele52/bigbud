import { expect, it } from "vitest";
import { RuntimeTaskId, TurnId, type OrchestrationTask } from "@bigbud/contracts";
import type { Thread } from "../../../models/types";
import { backgroundWorkQueuesPrompts } from "./ChatView.subagents.logic";
import { shouldQueuePromptWhileWorking } from "./chat-view/chat-view-prompt-queue.hooks";

const subagent: OrchestrationTask = {
  id: RuntimeTaskId.make("pi:thread-1:0:run-1"),
  kind: "providerSubagent",
  nativeId: "run-1",
  status: "inProgress",
  subject: "Background reviewer",
  background: true,
  source: "observed",
  freshness: { sessionEpoch: "0", sourcePriority: 3, observedOrdinal: 1 },
  createdAt: "2026-12-23T00:00:00Z",
  updatedAt: "2026-12-23T00:00:00Z",
};

const thread = (
  activeTurnId: TurnId | undefined,
  providerAgents: OrchestrationTask[] = [subagent],
): Pick<Thread, "session" | "providerAgents"> => ({
  session: {
    provider: "pi",
    status: activeTurnId ? "running" : "ready",
    orchestrationStatus: activeTurnId ? "running" : "ready",
    ...(activeTurnId ? { activeTurnId } : {}),
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
  },
  providerAgents,
});

/** Mirrors `useChatViewPromptQueue`'s queue decision. */
const queues = (input: {
  activeTurnInProgress: boolean;
  thread: Pick<Thread, "session" | "providerAgents">;
}) =>
  shouldQueuePromptWhileWorking({
    isWorking: input.activeTurnInProgress || backgroundWorkQueuesPrompts(input.thread),
    forceSendQueuedPrompt: false,
  });

it("sends, not queues, while only background subagents run with the root idle", () => {
  expect(backgroundWorkQueuesPrompts(thread(undefined))).toBe(false);
  expect(queues({ activeTurnInProgress: false, thread: thread(undefined) })).toBe(false);
});

it("keeps queueing while the root turn runs, with or without subagents", () => {
  const running = TurnId.make("turn-root");
  expect(backgroundWorkQueuesPrompts(thread(running))).toBe(true);
  expect(queues({ activeTurnInProgress: true, thread: thread(running) })).toBe(true);
  expect(queues({ activeTurnInProgress: true, thread: thread(running, []) })).toBe(true);
  expect(queues({ activeTurnInProgress: false, thread: thread(running) })).toBe(true);
});

it("covers owned OpenCode V2 descendant work the same way", () => {
  const retained = (activeTurnId?: TurnId) => {
    const base = thread(activeTurnId, []);
    return {
      ...base,
      session: { ...base.session!, provider: "opencodeV2" as const, retainedFamily: true },
    };
  };
  expect(queues({ activeTurnInProgress: false, thread: retained() })).toBe(false);
  expect(backgroundWorkQueuesPrompts(retained(TurnId.make("turn-root")))).toBe(true);
});

it("does not queue an idle thread without background work", () => {
  expect(backgroundWorkQueuesPrompts(thread(undefined, []))).toBe(false);
  expect(backgroundWorkQueuesPrompts(undefined)).toBe(false);
});
