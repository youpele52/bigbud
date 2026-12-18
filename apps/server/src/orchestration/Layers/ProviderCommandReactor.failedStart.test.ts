import { CommandId, ThreadId, TurnId } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { ProviderAdapterValidationError } from "../../provider/Errors.ts";
import {
  asMessageId,
  createHarness,
  registerProviderCommandReactorTestCleanup,
  waitFor,
} from "./ProviderCommandReactor.test.helpers.ts";
import { settleActiveTurn } from "./ProviderCommandReactor.test.settleTurn.ts";

const threadId = ThreadId.makeUnsafe("thread-1");
const submit = (id: string) => ({
  type: "thread.message.submit" as const,
  delivery: "auto" as const,
  threadId,
  commandId: CommandId.makeUnsafe(`submit-${id}`),
  message: { messageId: asMessageId(id), text: id },
  createdAt: new Date().toISOString(),
});

describe("provider admission recovery", () => {
  registerProviderCommandReactorTestCleanup();
  it.each(["claudeAgent", "cliProxy"] as const)(
    "keeps %s reusable after a local image failure",
    async (provider) => {
      const h = await createHarness({ threadModelSelection: { provider, model: "fake-model" } });
      h.sendTurn.mockImplementationOnce(
        () =>
          Effect.fail(
            new ProviderAdapterValidationError({
              provider,
              operation: "turn/start",
              issue: "Unsupported image. Try PNG.",
              notSubmitted: true,
            }),
          ) as never,
      );
      await Effect.runPromise(h.engine.dispatch(submit("invalid")));
      await waitFor(
        async () =>
          (await Effect.runPromise(h.engine.getReadModel())).threads[0]?.session?.status ===
          "error",
      );
      await Effect.runPromise(h.engine.dispatch(submit("corrected")));
      await waitFor(() => h.sendTurn.mock.calls.length === 2);
      await h.drain();
      expect(
        h.sendTurn.mock.calls.map(
          ([input]) => (input as { requestMessageId: string }).requestMessageId,
        ),
      ).toEqual(["invalid", "corrected"]);
      expect(h.startSession).toHaveBeenCalledTimes(1);
      expect(h.stopSession).not.toHaveBeenCalled();
      const thread = (await Effect.runPromise(h.engine.getReadModel())).threads[0]!;
      expect(thread.session?.status).toBe("running");
      expect(thread.pendingTurnStart).toBeNull();
      expect(thread.messages.filter((m) => m.role === "user").map((m) => m.id)).toEqual([
        "invalid",
        "corrected",
      ]);
    },
  );

  it("parks behind real work missed by the projection, then delivers the queued message once", async () => {
    const h = await createHarness();
    const now = new Date().toISOString();
    const list = vi.spyOn(h.providerService, "listSessions").mockImplementation(() =>
      Effect.succeed([
        {
          threadId,
          provider: "codex",
          runtimeMode: "approval-required",
          status: "running",
          activeTurnId: TurnId.makeUnsafe("previous"),
          sessionEpoch: 0,
          createdAt: now,
          updatedAt: now,
        },
      ]),
    );
    await Effect.runPromise(h.engine.dispatch(submit("later")));
    await waitFor(
      async () =>
        (await Effect.runPromise(h.engine.getReadModel())).threads[0]?.pendingTurnStart == null,
    );
    await h.drain();
    const waiting = (await Effect.runPromise(h.engine.getReadModel())).threads[0]!;
    expect(waiting.session).toMatchObject({ activeTurnId: "previous", status: "running" });
    expect(waiting.queuedPrompts?.map((q) => q.id)).toEqual(["later"]);
    expect(h.sendTurn).not.toHaveBeenCalled();
    list.mockRestore();
    await settleActiveTurn(h.engine, "previous-finished", new Date().toISOString());
    await waitFor(() => h.sendTurn.mock.calls.length === 1);
    await h.drain();
    expect(h.sendTurn).toHaveBeenCalledTimes(1);
    expect(h.sendTurn.mock.calls[0]?.[0]).toMatchObject({ requestMessageId: "later" });
    expect(h.interruptTurn).not.toHaveBeenCalled();
    expect(h.stopSession).not.toHaveBeenCalled();
    const done = (await Effect.runPromise(h.engine.getReadModel())).threads[0]!;
    expect(done.queuedPrompts ?? []).toEqual([]);
    expect(done.messages.filter((m) => m.id === "later")).toHaveLength(1);
  });
});
