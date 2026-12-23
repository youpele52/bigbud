import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

vi.mock("./RpcProcess.ts", () => ({ createPiRpcProcess: vi.fn() }));

import {
  makeHarness,
  ofType,
  replyMessages,
} from "./Adapter.stream.providerInitiatedTurn.test.helpers.ts";

interface PiReplies {
  state: { isStreaming: boolean; pendingMessageCount?: number };
  prompt: () => Promise<{ disposition?: string } | undefined>;
}

/** A Pi reply is streaming; `replies` scripts how Pi answers the steered prompt and `get_state`. */
async function makeStreamingHarness(settled: boolean) {
  const harness = makeHarness({ settled });
  const replies: PiReplies = {
    state: { isStreaming: true },
    prompt: async () => undefined,
  };
  harness.request.mockImplementation((async (command: { type: string }) => ({
    type: "response" as const,
    success: true,
    data: command.type === "get_state" ? replies.state : await replies.prompt(),
  })) as never);
  await harness.feed({ type: "agent_start" }, ...replyMessages("parent replying"));
  const syntheticTurnId = harness.session.activeTurnId;
  const completed = () =>
    ofType(harness.events, "turn.completed")
      .filter((event) => event.turnId !== syntheticTurnId)
      .map((event) => [event.turnId, event.payload.state]);
  const lastState = () => ofType(harness.events, "session.state.changed").at(-1)?.payload.state;
  const interrupt = () =>
    Effect.runPromise(harness.methods.interruptTurn(harness.session.threadId, undefined));
  return { ...harness, replies, completed, lastState, interrupt };
}

for (const settled of [false, true]) {
  const end = { type: settled ? "agent_settled" : "agent_end" } as const;

  describe(`Pi steered turn that is never accepted (${end.type})`, () => {
    it("settles after a prompt response without a disposition when Pi is idle", async () => {
      const harness = await makeStreamingHarness(settled);
      await harness.feed({ type: "turn_end", message: { stopReason: "length" } });
      harness.replies.state = { isStreaming: false, pendingMessageCount: 0 };

      const result = await harness.send("/extension-command");

      expect(harness.completed()).toEqual([[result.turnId, "completed"]]);
      expect(harness.session.activeTurnId).toBeUndefined();
      expect(harness.session.agentRunning).toBe(false);
      expect(harness.session.awaitingAcceptanceTurnId).toBeUndefined();
      expect(harness.lastState()).toBe("ready");
    });

    it("keeps waiting while Pi has the prompt queued", async () => {
      const harness = await makeStreamingHarness(settled);
      harness.replies.state = { isStreaming: false, pendingMessageCount: 1 };

      const result = await harness.send("queued");

      expect(harness.completed()).toEqual([]);
      expect(harness.session.awaitingAcceptanceTurnId).toBe(result.turnId);
    });

    it("settles when an ignored end event finds Pi idle", async () => {
      const harness = await makeStreamingHarness(settled);
      const result = await harness.send("consumed input");
      harness.replies.state = { isStreaming: false };

      await harness.feed(end);

      await vi.waitFor(() => expect(harness.completed()).toEqual([[result.turnId, "completed"]]));
      expect(harness.session.agentRunning).toBe(false);
      expect(harness.lastState()).toBe("ready");
    });

    it("settles locally on Stop when Pi is already idle", async () => {
      const harness = await makeStreamingHarness(settled);
      const result = await harness.send("consumed input");
      harness.replies.state = { isStreaming: false };

      await harness.interrupt();

      expect(harness.completed()).toEqual([[result.turnId, "interrupted"]]);
      expect(harness.session.activeTurnId).toBeUndefined();
      expect(harness.lastState()).toBe("ready");
    });

    it("leaves Stop to Pi's end events while it is still streaming", async () => {
      const harness = await makeStreamingHarness(settled);
      await harness.send("steered");
      await harness.interrupt();
      expect(harness.completed()).toEqual([]);
    });

    it("emits ready when the prompt is handled after an ignored end event", async () => {
      const harness = await makeStreamingHarness(settled);
      harness.replies.prompt = async () => {
        await harness.feed(end);
        return { disposition: "handled" };
      };

      const result = await harness.send("/extension-command");

      expect(harness.completed()).toEqual([[result.turnId, "completed"]]);
      expect(harness.session.agentRunning).toBe(false);
      expect(harness.lastState()).toBe("ready");
    });

    it("emits ready when the prompt is rejected after an ignored end event", async () => {
      const harness = await makeStreamingHarness(settled);
      harness.replies.prompt = async () => {
        await harness.feed(end);
        throw new Error("rejected");
      };

      await expect(harness.send("user message")).rejects.toThrow();

      expect(harness.completed()).toEqual([]);
      expect(harness.session.activeTurnId).toBeUndefined();
      expect(harness.session.agentRunning).toBe(false);
      expect(harness.lastState()).toBe("ready");
    });
  });
}
