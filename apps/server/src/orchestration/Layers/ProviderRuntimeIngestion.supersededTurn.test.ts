import { CommandId, MessageId, type OrchestrationEvent } from "@bigbud/contracts";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  asEventId,
  asItemId,
  asThreadId,
  asTurnId,
  createHarness,
  registerProviderRuntimeIngestionTestCleanup,
  waitForThread,
} from "./ProviderRuntimeIngestion.test.helpers.ts";

const threadId = asThreadId("thread-1");
const first = asTurnId("turn-1");
const second = asTurnId("turn-2");
const now = () => new Date().toISOString();

/** Turn 1 streams and has a queued follow-up when the provider moves on to turn 2. */
async function supersede(projection: "moved-on" | "behind") {
  const harness = await createHarness({ provider: "claudeAgent" });
  const base = { provider: "claudeAgent" as const, threadId };
  harness.emit({
    ...base,
    type: "turn.started",
    eventId: asEventId("start-1"),
    turnId: first,
    createdAt: now(),
  });
  harness.emit({
    ...base,
    type: "content.delta",
    eventId: asEventId("delta-1"),
    turnId: first,
    itemId: asItemId("item-1"),
    payload: { streamKind: "assistant_text", delta: "background reply" },
    createdAt: now(),
  });
  await harness.drain();
  await waitForThread(harness.engine, (thread) => thread.session?.activeTurnId === first);
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.message.submit",
      commandId: CommandId.make("queue"),
      threadId,
      message: { messageId: MessageId.make("queued"), text: "queued follow-up" },
      delivery: "auto",
      createdAt: now(),
    }),
  );
  harness.setProviderSession({
    ...base,
    status: "running",
    runtimeMode: "approval-required",
    activeTurnId: second,
    createdAt: now(),
    updatedAt: now(),
  });
  if (projection === "moved-on") {
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("session-turn-2"),
        threadId,
        session: {
          threadId,
          status: "running",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: second,
          reason: null,
          lastError: null,
          updatedAt: now(),
        },
        createdAt: now(),
      }),
    );
  }
  const complete = async (turnId: typeof first, eventId: string) => {
    harness.emit({
      ...base,
      type: "turn.completed",
      eventId: asEventId(eventId),
      turnId,
      status: "completed",
      createdAt: now(),
    });
    await harness.drain();
  };
  const read = async () => {
    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
      ),
    );
    return {
      thread: (await Effect.runPromise(harness.engine.getReadModel())).threads[0]!,
      persisted: (await harness.getPersistedSnapshot()).threads[0]!,
      settled: events.flatMap((event) =>
        event.type === "thread.turn-settled" ? [event.payload.turnId] : [],
      ),
    };
  };
  return { complete, read };
}

describe("ProviderRuntimeIngestion superseded turn completion", () => {
  registerProviderRuntimeIngestionTestCleanup();

  it.each(["moved-on", "behind"] as const)(
    "settles and cleans up turn 1 without releasing the queue (projection %s)",
    async (projection) => {
      const { complete, read } = await supersede(projection);
      await complete(first, "complete-1");
      const { thread, persisted, settled } = await read();

      expect(settled).toEqual([first]);
      expect(thread.session).toMatchObject({ status: "running", activeTurnId: second });
      expect(thread.latestTurn).toMatchObject({ turnId: second, state: "running" });
      expect(persisted.latestTurn).toMatchObject({ turnId: second, state: "running" });
      expect(thread.messages.find((message) => message.turnId === first)).toMatchObject({
        text: "background reply",
        streaming: false,
      });
      expect(thread.queuedPrompts).toHaveLength(1);
      expect(thread.messages.some((message) => message.text === "queued follow-up")).toBe(false);
    },
  );

  it("ignores a repeated completion and a turn that never ran", async () => {
    const { complete, read } = await supersede("moved-on");
    await complete(first, "complete-1");
    await complete(first, "complete-1-again");
    await complete(asTurnId("turn-never-ran"), "complete-unknown");
    const { thread, settled } = await read();

    expect(settled).toEqual([first]);
    expect(thread.session).toMatchObject({ status: "running", activeTurnId: second });
    expect(thread.queuedPrompts).toHaveLength(1);
  });
});
