/** How a send and a turn Devin started on its own share the session. */
import { ApprovalRequestId } from "@bigbud/contracts";
import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import { closeAcpProviderTurn } from "../../acp/AcpProviderTurns.ts";
import { makeProviderTurnHarness } from "../../acp/AcpProviderTurns.test.helpers.ts";
import { PARENT, agentText, childToolCall } from "../../acp/AcpSubagents.test.helpers.ts";
import { makeSendTurnEffect } from "./Adapter.sendTurn.ts";

type Harness = ReturnType<typeof makeProviderTurnHarness>;

const sendTurn = (h: Harness) =>
  makeSendTurnEffect(
    {
      ...h.deps,
      fileSystem: {} as never,
      attachmentsDir: "/tmp",
      requireSession: () => Effect.succeed(h.ctx),
      turnScope: h.ctx.scope,
    },
    { threadId: h.ctx.threadId, input: "and the tests?" },
  );

const rootTool = { ...childToolCall("in_progress"), sessionId: PARENT };

const count = (h: Harness, type: string) => h.types().filter((t) => t === type).length;

const openOwnTurn = async (h: Harness) => {
  await h.send(agentText(PARENT, "working"));
  await expect.poll(h.types).toContain("content.delta");
  return h.ctx.activeTurnId;
};

/** Makes the event consumer wait on `gate` before publishing a reply chunk. */
function gateContent(h: Harness) {
  const gate = Deferred.makeUnsafe<void>();
  const offer = h.deps.offerRuntimeEvent;
  h.deps.offerRuntimeEvent = (event) =>
    event.type === "content.delta"
      ? Deferred.await(gate).pipe(Effect.andThen(offer(event)))
      : offer(event);
  return gate;
}

describe("Devin sendTurn and provider-initiated turns", () => {
  it("gives output arriving during send preparation a turn that ends first", async () => {
    for (const alreadyOpen of [false, true]) {
      const h = makeProviderTurnHarness();
      const own = alreadyOpen ? await openOwnTurn(h) : undefined;
      // Mode configuration yields while the prompt is being prepared.
      Object.assign(h.ctx, {
        acp: {
          ...h.acp,
          getModeState: Effect.promise(async () => {
            await h.send(agentText(PARENT, "during preparation"));
            await expect.poll(() => count(h, "content.delta")).toBe(alreadyOpen ? 2 : 1);
          }).pipe(Effect.andThen(h.acp.getModeState)),
        },
      });
      const result = await Effect.runPromise(sendTurn(h));
      await expect.poll(() => count(h, "turn.completed")).toBe(2);
      const deltas = h.events.filter((event) => event.type === "content.delta");
      expect(deltas.every((event) => event.turnId !== undefined)).toBe(true);
      expect(deltas.every((event) => event.turnId !== result.turnId)).toBe(true);
      if (own) expect(deltas.map((event) => event.turnId)).toEqual([own, own]);
      const turns = h.events.filter((event) => event.type.startsWith("turn."));
      expect(turns.map((event) => [event.type, event.turnId === result.turnId])).toEqual([
        ["turn.started", false],
        ["turn.completed", false],
        ["turn.started", true],
        ["turn.completed", true],
      ]);
      await h.close();
    }
  });

  it("closes a later provider turn after a send left a tool call running", async () => {
    const h = makeProviderTurnHarness();
    const acp = {
      ...h.acp,
      prompt: (payload: Parameters<typeof h.acp.prompt>[0]) =>
        Effect.promise(() => h.send(rootTool)).pipe(Effect.andThen(h.acp.prompt(payload))),
    };
    Object.assign(h.ctx, { acp });
    await Effect.runPromise(sendTurn(h));
    await expect.poll(() => count(h, "turn.completed")).toBe(1);
    await h.send(agentText(PARENT, "background news"));
    await expect.poll(() => count(h, "turn.completed")).toBe(2);
    await h.close();
  });

  it("keeps a turn open for a call that reports again after the prompt returned", async () => {
    const h = makeProviderTurnHarness();
    await h.send(rootTool);
    await Effect.runPromise(h.acp.prompt({ prompt: [] }));
    await h.send(rootTool);
    expect(await Effect.runPromise(h.acp.rootWork!.hasOpenToolCalls)).toBe(true);
    await h.close();
  });

  it("refuses a send without closing the turn that waits for an approval", async () => {
    const h = makeProviderTurnHarness();
    const own = await openOwnTurn(h);
    h.ctx.pendingApprovals.set(ApprovalRequestId.make("approval"), {
      decision: Deferred.makeUnsafe(),
      kind: "execute",
    });
    await expect(Effect.runPromise(sendTurn(h))).rejects.toThrow();
    expect(h.ctx.activeTurnId).toBe(own);
    expect(h.types()).not.toContain("turn.completed");
    await h.close();
  });

  it("finishes a close whose caller is interrupted mid-drain", async () => {
    for (const interrupted of ["send", "stop"] as const) {
      const h = makeProviderTurnHarness();
      const gate = gateContent(h);
      await h.send(agentText(PARENT, "working"));
      await expect.poll(h.types).toContain("item.started");
      const close: Effect.Effect<unknown, unknown> =
        interrupted === "send" ? sendTurn(h) : closeAcpProviderTurn(h.deps, h.ctx, "cancelled");
      const fiber = Effect.runFork(close);
      await expect.poll(() => h.ctx.providerTurn?.closing).toBeDefined();
      const interrupt = Effect.runPromise(Fiber.interrupt(fiber));
      await Effect.runPromise(Deferred.succeed(gate, undefined));
      await interrupt;
      expect(count(h, "turn.completed")).toBe(1);
      expect(h.ctx.providerTurn).toBeUndefined();
      expect(h.ctx.activeTurnId).toBeUndefined();
      expect(h.ctx.session.status).toBe("ready");
      await h.close();
    }
  });

  it("puts output arriving while a turn closes into a new turn", async () => {
    const h = makeProviderTurnHarness();
    const gate = gateContent(h);
    await h.send(agentText(PARENT, "working"));
    await expect.poll(h.types).toContain("item.started");
    const own = h.ctx.activeTurnId;
    const close = Effect.runPromise(closeAcpProviderTurn(h.deps, h.ctx, "completed"));
    await expect.poll(() => h.ctx.providerTurn?.closing).toBeDefined();
    await h.send(agentText(PARENT, "more"));
    await Effect.runPromise(Deferred.succeed(gate, undefined));
    await close;
    await expect.poll(() => count(h, "content.delta")).toBe(2);
    const deltas = h.events.filter((event) => event.type === "content.delta");
    expect(deltas[0]?.turnId).toBe(own);
    expect(deltas[1]?.turnId).toBeDefined();
    expect(deltas[1]?.turnId).not.toBe(own);
    await h.close();
  });
});
