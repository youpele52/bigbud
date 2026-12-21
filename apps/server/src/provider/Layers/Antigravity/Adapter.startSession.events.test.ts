import { TurnId } from "@bigbud/contracts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { AcpParsedSessionEvent } from "../../acp/AcpRuntimeModel.ts";
import { makeToolCallState } from "../../acp/AcpRuntimeModel.toolCalls.ts";
import { handleAntigravitySessionEvent } from "./Adapter.startSession.events.ts";
import { makeAgyContext, makeAgyRuntime, recordEvents } from "./Adapter.test.helpers.ts";

const TURN = TurnId.make("turn-agy");

function toolEvent(
  update: Record<string, unknown> & { toolCallId: string; title?: string },
): AcpParsedSessionEvent {
  return {
    _tag: "ToolCallUpdated",
    toolCall: makeToolCallState(update as never)!,
    rawPayload: { sessionId: "s", update: { sessionUpdate: "tool_call", ...update } },
  };
}

const delta: AcpParsedSessionEvent = { _tag: "ContentDelta", text: "hi", rawPayload: {} };

function setup(activeTurnId: TurnId | null = TURN) {
  const cancel = vi.fn();
  const ctx = makeAgyContext(makeAgyRuntime({ cancel: Effect.sync(cancel) }), {
    activeTurnId: activeTurnId ?? undefined,
  });
  const recorder = recordEvents();
  const handle = (event: AcpParsedSessionEvent) =>
    Effect.runPromise(handleAntigravitySessionEvent(recorder, ctx, event));
  return { ctx, recorder, handle, cancel };
}

describe("Antigravity session events", () => {
  it("reports idle mode changes without treating them as resumed work", async () => {
    const { recorder, handle, cancel } = setup(null);
    await handle({ _tag: "ModeChanged", modeId: "plan" });
    expect(recorder.events[0]).toMatchObject({
      type: "session.configured",
      payload: { config: { providerModeId: "plan" } },
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it("shows update_steps as a plan and drops its tool rows", async () => {
    const { recorder, handle } = setup();
    await handle(
      toolEvent({
        toolCallId: "call_steps",
        title: "Run update_steps",
        kind: "other",
        rawInput: { steps: [{ title: "Read code", status: "done" }, { title: "Fix" }] },
      }),
    );
    await handle(toolEvent({ toolCallId: "call_steps", status: "completed" }));
    expect(recorder.types()).toEqual(["turn.plan.updated"]);
  });

  it("restores the raw title before normalising tool calls", async () => {
    const { recorder, handle } = setup();
    await handle(
      toolEvent({
        toolCallId: "call_cmd",
        title: "sleep 20",
        kind: "execute",
        rawInput: { CommandLine: "sleep 20" },
      }),
    );
    expect(recorder.types()).toEqual(["item.updated"]);
    expect(JSON.stringify(recorder.events[0])).toContain('"command":"sleep 20"');
  });

  it("counts and drops updates that arrive with no active turn", async () => {
    const { ctx, recorder, handle, cancel } = setup(null);
    await handle(delta);
    await handle(toolEvent({ toolCallId: "call_bg", title: "Run ls" }));
    expect(recorder.events).toEqual([]);
    expect(ctx.idleUpdateCount).toBe(2);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancels a turn agy continues after resume, once, before the next prompt", async () => {
    const { ctx, recorder, handle, cancel } = setup(null);
    ctx.awaitingFirstPrompt = true;
    await handle(delta);
    await handle(delta);
    expect(cancel).toHaveBeenCalledOnce();
    expect(recorder.events).toEqual([]);
  });
});
