/** How a provider-initiated turn ends: its reply segment, running tools, and Stop. */
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { closeAcpProviderTurn, noteAcpOutOfTurnActivity } from "./AcpProviderTurns.ts";
import { makeProviderTurnHarness } from "./AcpProviderTurns.test.helpers.ts";
import {
  PARENT,
  agentText,
  announceChild,
  childToolCall,
  subagentUpdate,
} from "./AcpSubagents.test.helpers.ts";
import { interruptAcpTurn } from "./AcpTurnInterrupt.ts";

const rootTool = (status: "in_progress" | "failed") => ({
  ...childToolCall(status === "failed" ? "failed" : "in_progress"),
  sessionId: PARENT,
});

const stop = (h: ReturnType<typeof makeProviderTurnHarness>) =>
  Effect.runPromise(
    interruptAcpTurn({ provider: "devin", ctx: h.ctx, settlePending: () => Effect.void }).pipe(
      Effect.andThen(closeAcpProviderTurn(h.deps, h.ctx, "cancelled")),
    ),
  );

const turnStarts = (h: ReturnType<typeof makeProviderTurnHarness>) =>
  h.types().filter((type) => type === "turn.started").length;

describe("ACP provider-initiated turn lifecycle", () => {
  it("completes its reply before the turn, so the next reply is a new message", async () => {
    const h = makeProviderTurnHarness();
    for (const text of ["first reply", "second reply"]) {
      const done = h.types().filter((type) => type === "turn.completed").length;
      await h.send(agentText(PARENT, text));
      await expect
        .poll(() => h.types().filter((t) => t === "turn.completed").length)
        .toBe(done + 1);
    }
    const reply = [
      "turn.started",
      "item.started",
      "content.delta",
      "item.completed",
      "turn.completed",
    ];
    expect(h.types()).toEqual([...reply, ...reply]);
    expect(h.events[3]?.turnId).toBe(h.events[0]?.turnId);
    expect(h.events[6]?.itemId).not.toBe(h.events[1]?.itemId);
    await h.close();
  });

  it("stays open while a root tool call is running", async () => {
    const h = makeProviderTurnHarness();
    await h.send(rootTool("in_progress"));
    await expect.poll(() => turnStarts(h)).toBe(1);
    await Effect.runPromise(Effect.sleep("150 millis"));
    expect(h.types()).not.toContain("turn.completed");
    await h.send(rootTool("failed"));
    await expect.poll(h.types).toContain("turn.completed");
    await h.close();
  });

  it("opens no turn for trailing output after Stop", async () => {
    const h = makeProviderTurnHarness();
    await h.send(rootTool("in_progress"));
    await expect.poll(() => turnStarts(h)).toBe(1);
    await stop(h);
    await h.send(rootTool("failed"));
    await h.send(agentText(PARENT, "stopped"));
    await Effect.runPromise(Effect.sleep("100 millis"));
    expect(turnStarts(h)).toBe(1);
    await h.close();
  });

  it("opens turns again once a subagent that was not cancelled reports work", async () => {
    const h = makeProviderTurnHarness();
    await h.sendSubagent(announceChild);
    await h.sendSubagent(subagentUpdate({ sessionId: "sess_plain", title: "Docs writer" }));
    await stop(h);
    // The cancelled child winding down is not new work.
    await h.send(childToolCall("failed"));
    await h.send(agentText(PARENT, "trailing"));
    await Effect.runPromise(Effect.sleep("50 millis"));
    expect(turnStarts(h)).toBe(0);
    await h.sendSubagent(subagentUpdate({ sessionId: "sess_plain", state: { state: "running" } }));
    await h.send(agentText(PARENT, "the docs writer finished"));
    await expect.poll(() => turnStarts(h)).toBe(1);
    await h.close();
  });

  it("opens no turn while a send holds them off", async () => {
    const h = makeProviderTurnHarness();
    h.ctx.providerTurnHolds = 1;
    expect(await Effect.runPromise(noteAcpOutOfTurnActivity(h.deps, h.ctx))).toBeUndefined();
    expect(h.events).toEqual([]);
    await h.close();
  });
});
