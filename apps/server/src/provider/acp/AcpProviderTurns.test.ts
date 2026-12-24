import { EventId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import type { ProviderRuntimeEvent } from "@bigbud/contracts/orchestration/providerRuntime.events.ts";
import { Effect, Exit, Scope } from "effect";
import { describe, expect, it } from "vitest";

import {
  closeAcpProviderTurn,
  isAcpProviderTurnActive,
  noteAcpOutOfTurnActivity,
  type AcpProviderTurnContext,
  type AcpProviderTurnDeps,
} from "./AcpProviderTurns.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";
import { initialAcpTurnState } from "./AcpTurnSettlement.ts";

function setup() {
  const events: Array<ProviderRuntimeEvent> = [];
  const scope = Effect.runSync(Scope.make());
  const deps: AcpProviderTurnDeps = {
    provider: "devin",
    nowIso: Effect.succeed("2026-12-23T00:00:00.000Z"),
    makeEventStamp: () =>
      Effect.succeed({
        eventId: EventId.make(crypto.randomUUID()),
        createdAt: "2026-12-23T00:00:00.000Z",
      }),
    offerRuntimeEvent: (event) => Effect.sync(() => void events.push(event)),
    quiet: "40 millis",
  };
  const ctx: AcpProviderTurnContext = {
    threadId: ThreadId.make("thread-acp"),
    sessionEpoch: 1,
    session: { provider: "devin", status: "ready", model: "swe-1" } as unknown as ProviderSession,
    acp: createFakeAcpSessionRuntime(),
    turns: [],
    activeTurnId: undefined,
    stopped: false,
    ...initialAcpTurnState(),
    scope,
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
  };
  const types = () => events.map((event) => event.type);
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return { events, deps, ctx, types, close };
}

describe("ACP provider-initiated turns (plan Phase 4 step 7)", () => {
  it("opens one turn for the agent's own output and ends it after a quiet period", async () => {
    const { deps, ctx, events, types, close } = setup();
    const turnId = await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx));
    expect(turnId).toBeDefined();
    expect(ctx.activeTurnId).toBe(turnId);
    expect(isAcpProviderTurnActive(ctx)).toBe(true);
    expect(events[0]).toMatchObject({
      type: "turn.started",
      turnId,
      payload: { model: "swe-1" },
      raw: { method: "devin/synthetic-turn-start" },
    });
    // Further output joins the same turn.
    expect(await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx))).toBe(turnId);
    await expect.poll(types).toEqual(["turn.started", "turn.completed"]);
    expect(events[1]).toMatchObject({ turnId, payload: { state: "completed" } });
    expect(ctx.activeTurnId).toBeUndefined();
    expect(ctx.session.status).toBe("ready");
    await close();
  });

  it("stays open while an approval or question is pending", async () => {
    const { deps, ctx, types, close } = setup();
    (ctx.pendingApprovals as Map<string, unknown>).set("approval-1", {});
    await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx));
    await Effect.runPromise(Effect.sleep("120 millis"));
    expect(types()).toEqual(["turn.started"]);
    (ctx.pendingApprovals as Map<string, unknown>).clear();
    await expect.poll(types).toEqual(["turn.started", "turn.completed"]);
    await close();
  });

  it("is closed before the user's next turn, or cancelled on Stop", async () => {
    const { deps, ctx, events, close } = setup();
    const first = await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx));
    expect(await Effect.runPromise(closeAcpProviderTurn(deps, ctx, "completed"))).toBe(true);
    const second = await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx));
    expect(await Effect.runPromise(closeAcpProviderTurn(deps, ctx, "cancelled"))).toBe(true);
    expect(events.map((event) => [event.type, event.turnId])).toEqual([
      ["turn.started", first],
      ["turn.completed", first],
      ["turn.started", second],
      ["turn.completed", second],
    ]);
    expect(events[3]).toMatchObject({ payload: { state: "cancelled" } });
    // Nothing to close: no event, and a later quiet timer cannot fire.
    expect(await Effect.runPromise(closeAcpProviderTurn(deps, ctx, "completed"))).toBe(false);
    await Effect.runPromise(Effect.sleep("80 millis"));
    expect(events).toHaveLength(4);
    await close();
  });

  it("never replaces a user turn or opens one after the session stopped", async () => {
    const { deps, ctx, events, close } = setup();
    const userTurn = TurnId.make("user-turn");
    ctx.activeTurnId = userTurn;
    expect(await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx))).toBe(userTurn);
    expect(await Effect.runPromise(closeAcpProviderTurn(deps, ctx, "completed"))).toBe(false);
    ctx.activeTurnId = undefined;
    ctx.stopped = true;
    expect(await Effect.runPromise(noteAcpOutOfTurnActivity(deps, ctx))).toBeUndefined();
    expect(events).toEqual([]);
    await close();
  });
});
