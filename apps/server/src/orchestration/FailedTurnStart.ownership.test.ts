import { CommandId, MessageId, TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import { describe, expect, it } from "vitest";
import { now, readModel, threadId } from "./deciderThreads.turn.queue.test.helpers.ts";
import { apply, thread } from "./PendingTurnStart.test.helpers.ts";
import { buildThreadReconciliationCommand } from "./Layers/ProviderRuntimeIngestion.reconcile.ts";

const messageId = MessageId.makeUnsafe("same-message");
const pendingTurnStart = { requestedAt: now, requestedSequence: 4, messageId };
const failure = {
  type: "thread.turn.start.failed" as const,
  threadId,
  messageId,
  commandId: CommandId.makeUnsafe("late-failure"),
  context: "provider-turn-start" as const,
  detail: "Did not start",
  createdAt: "2026-08-01T00:10:00.000Z",
};

describe("failed start ownership", () => {
  it("does not park or time out a later attempt with the same message ID", async () => {
    const model = readModel({ pendingTurnStart });
    expect(await apply(model, { ...failure, expectedStartSequence: 2 })).toBe(model);
    expect(
      await apply(model, {
        type: "thread.message.submit",
        threadId,
        commandId: CommandId.makeUnsafe("late-refusal"),
        expectedStartSequence: 2,
        redeliverSentMessage: true,
        delivery: "queue",
        message: { messageId, text: "later" },
        createdAt: now,
      }),
    ).toBe(model);
  });

  it("preserves the previous answer on an unbound start failure even when failure time differs", async () => {
    const previous = {
      turnId: TurnId.makeUnsafe("previous"),
      state: "completed" as const,
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      assistantMessageId: MessageId.makeUnsafe("answer"),
    };
    const model = readModel({ pendingTurnStart, latestTurn: previous });
    const result = thread(await apply(model, { ...failure, expectedStartSequence: 4 }));
    expect(result.latestTurn).toEqual(previous);
    expect(result.pendingTurnStart).toBeNull();
    expect(result.session?.status).toBe("error");
  });

  it.each(["error", "starting"] as const)(
    "rejects a stale %s reconciliation when a pending start appeared",
    async (status) => {
      const session = {
        threadId,
        status,
        activeTurnId: null,
        providerName: "codex" as const,
        runtimeMode: "full-access" as const,
        lastError: null,
        updatedAt: now,
        sessionEpoch: 1,
      };
      const command = buildThreadReconciliationCommand({
        thread: thread(readModel({ session })),
        occurredAt: now,
        liveSession: {
          threadId,
          provider: "codex",
          runtimeMode: "full-access",
          createdAt: now,
          updatedAt: now,
          status: "running",
          activeTurnId: TurnId.makeUnsafe("old"),
          sessionEpoch: 1,
        },
      });
      expect(command?.type).toBe("thread.session.set");
      const model = readModel({ session, pendingTurnStart });
      expect(await apply(model, command!)).toBe(model);
    },
  );
});
