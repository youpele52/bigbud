import { CommandId, type ProviderKind } from "@bigbud/contracts";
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
  failures,
  type Harness,
  THREAD,
} from "./ProviderCommandReactor.sessionRecovery.test.helpers.ts";

const ACP_PROVIDERS: ReadonlyArray<ProviderKind> = ["cursor", "devin", "antigravity"];

const interrupt = (harness: Harness, id: string) =>
  Effect.runPromise(
    harness.engine.dispatch({
      type: "thread.turn.interrupt",
      commandId: CommandId.make(`cmd-interrupt-${id}`),
      threadId: THREAD,
      turnId: asTurnId("turn-1"),
      createdAt: new Date(Date.now() + 2000).toISOString(),
    }),
  );

const activeTurnId = async (harness: Harness) =>
  (await Effect.runPromise(harness.engine.getReadModel())).threads.find(
    (thread) => thread.id === THREAD,
  )?.session?.activeTurnId;

// The reactor handles one command per thread at a time, so Stop only reaches the provider once
// `sendTurn` has returned. The ACP adapters therefore return when the turn has started.
describe("ProviderCommandReactor with a background-settling ACP turn", () => {
  registerProviderCommandReactorTestCleanup();

  it.each(ACP_PROVIDERS)(
    "%s: an interrupt reaches the provider while the turn is still running",
    async (provider) => {
      const harness = await createHarness({
        threadModelSelection: { provider, model: "default" },
      });
      // The harness `sendTurn` returns with the session still running, as the adapters now do.
      await dispatchTurn(harness, "running", "long task");
      await waitFor(() => harness.sendTurn.mock.calls.length === 1);
      await waitFor(async () => (await activeTurnId(harness)) === asTurnId("turn-1"));

      await interrupt(harness, "running");
      await waitFor(() => harness.interruptTurn.mock.calls.length === 1);
      expect(harness.interruptTurn.mock.calls[0]?.[0]).toMatchObject({
        threadId: THREAD,
        turnId: "turn-1",
      });
      expect(await failures(harness)).toEqual([]);
    },
  );

  it("cannot deliver an interrupt while a sendTurn waits for the whole turn", async () => {
    const harness = await createHarness({
      threadModelSelection: { provider: "cursor", model: "default" },
    });
    const turnEnded = Effect.runSync(Deferred.make<void>());
    const deliverTurn = harness.sendTurn.getMockImplementation()!;
    // What the adapters did before: the call only returned when the prompt had settled.
    harness.sendTurn.mockImplementationOnce(
      (input: unknown) =>
        Effect.andThen(
          Deferred.await(turnEnded),
          Effect.suspend(() => deliverTurn(input)),
        ) as never,
    );
    await dispatchTurn(harness, "blocking", "long task");
    await waitFor(() => harness.sendTurn.mock.calls.length === 1);

    await interrupt(harness, "blocking");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(harness.interruptTurn).not.toHaveBeenCalled();

    await Effect.runPromise(Deferred.succeed(turnEnded, undefined));
    await waitFor(async () => (await activeTurnId(harness)) === asTurnId("turn-1"));
  });
});
