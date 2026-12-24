import { type ProviderSession, ThreadId } from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import { makeToolUpdateGate } from "../../command-admission/ToolUpdateGate.ts";

const attempts = vi.hoisted(() => [] as unknown[]);
vi.mock("./ProviderCommandReactorSessionOps.send.ts", () => ({
  sendTurnAttempt: () => (input: { recovery?: unknown }) =>
    Effect.sync(() => {
      attempts.push(input.recovery);
      return { turnId: "turn" };
    }),
}));
const { makeSendTurnForThread } = await import("./ProviderCommandReactorSessionOps.turn.ts");

const threadId = ThreadId.make("updated-thread");
const thread = {
  id: threadId,
  modelSelection: { provider: "codex", model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  messages: [],
  activities: [],
  session: null,
};

it("resumes the session that was stopped for an update once, then forgets it", async () => {
  const toolUpdates = makeToolUpdateGate();
  const resumeCursor = { threadId: "native" };
  toolUpdates.rememberStopped({ threadId, provider: "codex", resumeCursor });
  const services = {
    toolUpdates,
    threadModelSelections: new Map(),
    capabilityContextStates: new Map(),
    resolveThread: () => Effect.succeed(thread),
    orchestrationEngine: {
      getReadModel: () => Effect.succeed({ threads: [thread], projects: [] }),
    },
    providerService: { listSessions: () => Effect.succeed([] as ProviderSession[]) },
  };
  const send = makeSendTurnForThread((() => undefined) as never)(services as never);
  const input = {
    threadId,
    messageId: "message",
    messageText: "hello",
    modelSelection: thread.modelSelection,
    createdAt: "2026-12-22T00:00:00.000Z",
  };
  await Effect.runPromise(send(input as never) as Effect.Effect<unknown>);
  await Effect.runPromise(send(input as never) as Effect.Effect<unknown>);
  expect(attempts).toEqual([{ mode: "revive", resumeCursor }, undefined]);
});
