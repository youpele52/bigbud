/**
 * What happens to a Stop / "Stop & send" once the reactor has it, for the ACP providers whose
 * `sendTurn` now returns while the turn is still running (Devin, Cursor, Antigravity).
 */
import { CommandId, MessageId, type ProviderKind } from "@bigbud/contracts";
import { Deferred, Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  asTurnId,
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";
import {
  dispatchTurn,
  type Harness,
  THREAD,
} from "./ProviderCommandReactor.sessionRecovery.test.helpers.ts";

const ACP_PROVIDERS: ReadonlyArray<ProviderKind> = ["cursor", "devin", "antigravity"];

const thread = async (harness: Harness) =>
  (await Effect.runPromise(harness.engine.getReadModel())).threads.find((t) => t.id === THREAD);

async function queueMessage(harness: Harness, id: string) {
  const createdAt = new Date(Date.now() + 1500).toISOString();
  const messageId = MessageId.make(id);
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.message.submit",
      commandId: CommandId.make(`cmd-queue-${id}`),
      threadId: THREAD,
      message: { messageId, text: "queued follow-up" },
      delivery: "queue",
      createdAt,
    }),
  );
  return { messageId, createdAt };
}

/** The composer's "Stop & send": release the queued prompt, interrupting the observed turn. */
async function stopAndSend(harness: Harness, queued: { messageId: MessageId; createdAt: string }) {
  const current = await thread(harness);
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.queued-prompt.flush",
      commandId: CommandId.make("cmd-stop-and-send"),
      threadId: THREAD,
      messageIds: [queued.messageId],
      messageId: queued.messageId,
      promptVersions: [{ id: queued.messageId, createdAt: queued.createdAt, alreadySent: false }],
      userRelease: true,
      expectedTurnId: current?.session?.activeTurnId ?? null,
      expectedSessionEpoch: current?.session?.sessionEpoch ?? 0,
      createdAt: new Date(Date.now() + 2000).toISOString(),
    }),
  );
}

async function settleInterruptedTurn(harness: Harness) {
  const at = new Date(Date.now() + 3000).toISOString();
  await Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.turn.settle",
      commandId: CommandId.make("cmd-turn-1-interrupted"),
      threadId: THREAD,
      turnId: asTurnId("turn-1"),
      sessionEpoch: (await thread(harness))?.session?.sessionEpoch ?? 0,
      outcome: "interrupted",
      completedAt: at,
      createdAt: at,
    }),
  );
}

describe("Stop & send with a background-settling ACP turn", () => {
  registerProviderCommandReactorTestCleanup();

  it.each(ACP_PROVIDERS)(
    "%s: interrupts the running turn, then sends the queued prompt",
    async (provider) => {
      const harness = await createHarness({ threadModelSelection: { provider, model: "default" } });
      await dispatchTurn(harness, "running", "long task");
      await waitFor(async () => (await thread(harness))?.session?.activeTurnId === "turn-1");
      const queued = await queueMessage(harness, "queued-1");

      await stopAndSend(harness, queued);
      await waitFor(() => harness.interruptTurn.mock.calls.length === 1);
      // Acknowledged by the provider, so recovery has nothing to mark failed.
      await waitFor(async () => {
        const state = (await thread(harness))?.pendingTurnControlOperation?.state;
        return state !== undefined && state !== "requested";
      });
      expect((await thread(harness))?.pendingTurnControlOperation?.state).not.toBe("failed");
      expect(harness.sendTurn).toHaveBeenCalledOnce();

      await settleInterruptedTurn(harness);
      await waitFor(() => harness.sendTurn.mock.calls.length === 2);
      expect((harness.sendTurn.mock.calls[1]?.[0] as { input?: string }).input).toContain(
        "queued follow-up",
      );
      expect((await thread(harness))?.queuedPrompts).toEqual([]);
    },
  );

  it("a Stop queued behind a send that waits for the whole turn only arrives after it", async () => {
    const harness = await createHarness({
      threadModelSelection: { provider: "cursor", model: "default" },
    });
    const turnEnded = Effect.runSync(Deferred.make<void>());
    const deliverTurn = harness.sendTurn.getMockImplementation()!;
    harness.sendTurn.mockImplementationOnce(
      (input: unknown) =>
        Effect.andThen(
          Deferred.await(turnEnded),
          Effect.suspend(() => deliverTurn(input)),
        ) as never,
    );
    await dispatchTurn(harness, "blocking", "long task");
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.interrupt",
        commandId: CommandId.make("cmd-interrupt-blocked"),
        threadId: THREAD,
        turnId: asTurnId("turn-1"),
        createdAt: new Date(Date.now() + 2000).toISOString(),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(harness.interruptTurn).not.toHaveBeenCalled();

    // The old bug: the Stop is not lost, it is delivered late, once the whole turn has ended.
    await Effect.runPromise(Deferred.succeed(turnEnded, undefined));
    await waitFor(() => harness.interruptTurn.mock.calls.length === 1);
  });
});
