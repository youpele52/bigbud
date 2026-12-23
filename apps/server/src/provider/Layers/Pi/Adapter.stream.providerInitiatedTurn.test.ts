import { describe, expect, it, vi } from "vitest";

vi.mock("./RpcProcess.ts", () => ({ createPiRpcProcess: vi.fn() }));

import {
  makeHarness,
  ofType,
  replyMessages,
  USER_TURN,
} from "./Adapter.stream.providerInitiatedTurn.test.helpers.ts";

describe("Pi provider-initiated turns", () => {
  it("opens its own turn when Pi replies after the user's turn ended, and closes it on agent_end", async () => {
    const harness = makeHarness();
    await harness.feed(
      { type: "agent_start" },
      { type: "turn_start" },
      ...replyMessages("subagent finished"),
    );

    const [started] = ofType(harness.events, "turn.started");
    expect(started?.raw?.method).toBe("pi/synthetic-turn-start");
    const turnId = started!.turnId!;
    expect(turnId).not.toBe(USER_TURN);
    expect(harness.session.activeTurnId).toBe(turnId);
    expect(harness.session.turns.find((turn) => turn.id === turnId)?.synthetic).toBe(true);
    expect(harness.session.turns[0]?.items).toEqual([]);
    for (const type of ["content.delta", "item.completed"] as const) {
      expect(ofType(harness.events, type).every((event) => event.turnId === turnId)).toBe(true);
    }

    await harness.feed(
      { type: "turn_end", message: { stopReason: "stop" } },
      { type: "agent_end" },
    );
    const completed = ofType(harness.events, "turn.completed");
    expect(completed.map((event) => [event.turnId, event.payload.state])).toEqual([
      [turnId, "completed"],
    ]);
    expect(ofType(harness.events, "turn.started")).toHaveLength(1);
    expect(harness.session.activeTurnId).toBeUndefined();
  });

  it("closes the provider-initiated turn on agent_settled", async () => {
    const harness = makeHarness({ settled: true });
    await harness.feed({ type: "agent_start" }, ...replyMessages("later reply"));
    const turnId = ofType(harness.events, "turn.started")[0]!.turnId;
    await harness.feed({ type: "agent_settled" });
    expect(ofType(harness.events, "turn.completed").map((event) => event.turnId)).toEqual([turnId]);
    expect(harness.session.activeTurnId).toBeUndefined();
  });

  it("keeps appending output outside a Pi run, as before", async () => {
    const harness = makeHarness();
    await harness.feed(...replyMessages("late output"));
    expect(ofType(harness.events, "turn.started")).toHaveLength(0);
    expect(harness.session.activeTurnId).toBeUndefined();
    expect(harness.session.turns).toHaveLength(1);
    expect(harness.session.turns[0]?.items.length).toBeGreaterThan(0);
  });

  it("sends a normal prompt while only background subagents run", async () => {
    const harness = makeHarness();
    const result = await harness.send("hello while subagents run");
    expect(harness.request).toHaveBeenCalledWith({
      id: result.turnId,
      type: "prompt",
      message: "hello while subagents run",
    });
    expect(harness.session.activeTurnId).toBe(result.turnId);
    expect(harness.session.queuedTurnIds).toEqual([]);
    expect(ofType(harness.events, "turn.completed")).toHaveLength(0);
  });

  it("closes a running provider-initiated turn before the user's send and steers into the run", async () => {
    const harness = makeHarness();
    await harness.feed({ type: "agent_start" }, ...replyMessages("parent replying"));
    const syntheticTurnId = harness.session.activeTurnId;
    await harness.feed({ type: "turn_end", message: { stopReason: "stop" } });
    expect(harness.session.completedTurnBoundary).toBeDefined();

    const result = await harness.send("user message");
    expect(ofType(harness.events, "turn.completed").map((event) => event.turnId)).toEqual([
      syntheticTurnId,
    ]);
    expect(harness.request).toHaveBeenCalledWith({
      id: result.turnId,
      type: "prompt",
      message: "user message",
      streamingBehavior: "steer",
    });
    expect(harness.session.activeTurnId).toBe(result.turnId);
    expect(harness.session.queuedTurnIds).toEqual([]);
    expect(harness.session.completedTurnBoundary).toBeUndefined();

    await harness.feed(
      { type: "message_start", message: { role: "user" } },
      ...replyMessages("answer"),
      { type: "turn_end", message: { stopReason: "stop" } },
    );
    await harness.feed({ type: "agent_end" });
    expect(ofType(harness.events, "turn.completed").map((event) => event.turnId)).toEqual([
      syntheticTurnId,
      result.turnId,
    ]);
    expect(ofType(harness.events, "turn.started")).toHaveLength(1);
  });

  for (const settled of [false, true]) {
    const end = settled ? "agent_settled" : "agent_end";
    it(`ignores a stale ${end} until Pi accepts the steered turn`, async () => {
      const harness = makeHarness({ settled });
      await harness.feed({ type: "agent_start" }, ...replyMessages("parent replying"));
      const result = await harness.send("user message");

      await harness.feed({ type: "turn_end", message: { stopReason: "stop" } }, { type: end });
      expect(harness.session.activeTurnId).toBe(result.turnId);
      expect(harness.session.agentRunning).toBe(true);
      expect(ofType(harness.events, "turn.completed")).toHaveLength(1);

      await harness.feed({ type: "message_start", message: { role: "user" } });
      expect(harness.session.completedTurnBoundary).toBeUndefined();
      await harness.feed(
        ...replyMessages("answer"),
        { type: "turn_end", message: { stopReason: "length" } },
        { type: end },
      );
      const completed = ofType(harness.events, "turn.completed").at(-1);
      expect([completed?.turnId, completed?.payload.stopReason]).toEqual([result.turnId, "length"]);
      expect(harness.session.activeTurnId).toBeUndefined();
    });
  }

  it("settles an aborted steered turn that Pi never accepted", async () => {
    const harness = makeHarness({ settled: true });
    await harness.feed({ type: "agent_start" }, ...replyMessages("parent replying"));
    const result = await harness.send("user message");
    await harness.feed({ type: "agent_settled", aborted: true });
    expect(ofType(harness.events, "turn.completed").at(-1)?.turnId).toBe(result.turnId);
    expect(harness.session.awaitingAcceptanceTurnId).toBeUndefined();
  });
});
