import { EventId, ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import { describe, expect, it, vi } from "vitest";

import {
  settlePendingApprovalsAsCancelled as settleCursorApprovals,
  settlePendingUserInputsAsCancelled,
  type CursorSessionContext,
} from "../Layers/Cursor/Adapter.helpers.ts";
import { makeSendTurnEffect as makeCursorSendTurn } from "../Layers/Cursor/Adapter.sendTurn.ts";
import type { DevinSessionContext } from "../Layers/Devin/Adapter.helpers.ts";
import { makeSendTurnEffect as makeDevinSendTurn } from "../Layers/Devin/Adapter.sendTurn.ts";
import {
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "./acpPendingRequests.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";
import { makeAcpSessionStop } from "./AcpSessionStop.ts";
import { interruptAcpTurn } from "./AcpTurnInterrupt.ts";
import { ACP_TURN_STOPPED_REASON, initialAcpTurnState } from "./AcpTurnSettlement.ts";

const NOW = "2026-12-21T00:00:00.000Z";
const PROVIDERS = ["cursor", "devin"] as const;
type Context = CursorSessionContext | DevinSessionContext;

/** The real `sendTurn` of each adapter, with the interrupt wired as its `Adapter.ts` wires it. */
function harness(provider: (typeof PROVIDERS)[number], overrides: Partial<AcpSessionRuntimeShape>) {
  const threadId = ThreadId.make(`thread-${provider}-background`);
  const scope = Effect.runSync(Scope.make());
  const turnScope = Effect.runSync(Scope.make());
  const ctx = {
    threadId,
    sessionEpoch: 1,
    session: {
      provider,
      status: "ready",
      runtimeMode: "full-access",
      threadId,
      sessionEpoch: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
    scope,
    acp: { ...createFakeAcpSessionRuntime(), ...overrides },
    notificationFiber: undefined,
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    turns: [],
    lastPlanFingerprint: undefined,
    activeTurnId: undefined,
    ...initialAcpTurnState(),
    stopped: false,
  } as Context;
  const events: ProviderRuntimeEvent[] = [];
  const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
    Effect.sync(() => void events.push(event));
  const makeEventStamp = () =>
    Effect.succeed({ eventId: EventId.make(`evt-${events.length + 1}`), createdAt: NOW });
  const deps = {
    fileSystem: { readFile: () => Effect.die("unused") } as never,
    attachmentsDir: "/tmp",
    nowIso: Effect.succeed(NOW),
    makeEventStamp,
    offerRuntimeEvent,
    requireSession: () => Effect.succeed(ctx as never),
    turnScope,
  };
  const input = (model?: string) => ({
    threadId,
    input: "hello",
    attachments: [],
    ...(model ? { modelSelection: { provider, model } as never } : {}),
  });
  const send = (model?: string) =>
    provider === "cursor"
      ? makeCursorSendTurn(deps, input(model))
      : makeDevinSendTurn(deps, input(model));
  const interrupt = () =>
    provider === "cursor"
      ? interruptAcpTurn({
          provider,
          ctx: ctx as CursorSessionContext,
          settlePending: (session) =>
            settleCursorApprovals(session.pendingApprovals).pipe(
              Effect.andThen(settlePendingUserInputsAsCancelled(session.pendingUserInputs)),
            ),
        })
      : interruptAcpTurn({
          provider,
          ctx: ctx as DevinSessionContext,
          settlePending: (session) =>
            settlePendingApprovalsAsCancelled(session.pendingApprovals).pipe(
              Effect.andThen(settlePendingUserInputsAsEmptyAnswers(session.pendingUserInputs)),
            ),
        });
  const sessions = new Map<ThreadId, Context>([[threadId, ctx]]);
  const stop = makeAcpSessionStop<Context>({
    provider,
    sessions,
    settlePending: () => Effect.void,
    offerRuntimeEvent,
    makeEventStamp,
  });
  /** Waits for the background prompt settlement that `sendTurn` leaves running. */
  const settled = Effect.suspend(() => (ctx.turnFiber ? Fiber.join(ctx.turnFiber) : Effect.void));
  const types = () => events.map((event) => event.type);
  const terminal = () =>
    events.filter((event) => event.type === "turn.completed" || event.type === "turn.aborted");
  return { ctx, events, send, interrupt, stop, sessions, settled, types, terminal };
}

const gatedPrompt = () => {
  const gate = Effect.runSync(Deferred.make<void, EffectAcpErrors.AcpError>());
  const prompt = vi.fn(() => Deferred.await(gate).pipe(Effect.as({ stopReason: "cancelled" })));
  return { gate, prompt: prompt as never as AcpSessionRuntimeShape["prompt"] };
};

describe.each(PROVIDERS)("%s sendTurn settles its prompt in the background", (provider) => {
  it("returns once the turn has started, and an interrupt then cancels the turn", async () => {
    const { gate, prompt } = gatedPrompt();
    const h = harness(provider, {
      prompt,
      cancel: Deferred.succeed(gate, undefined).pipe(Effect.asVoid),
    });
    // The reactor handles one command per thread at a time: Stop is only reachable after this.
    const started = await Effect.runPromise(h.send());
    expect(h.types()).toEqual(["turn.started"]);
    expect(h.ctx.activeTurnId).toBe(started.turnId);
    expect(h.ctx.session.status).toBe("running");

    await Effect.runPromise(h.interrupt().pipe(Effect.andThen(h.settled)));
    expect(h.terminal().map((event) => event.type)).toEqual(["turn.completed"]);
    expect(h.terminal()[0]).toMatchObject({ turnId: started.turnId });
    expect(h.terminal()[0]?.payload).toMatchObject({ state: "cancelled" });
    expect(h.ctx.activeTurnId).toBeUndefined();
    expect(h.ctx.session.status).toBe("ready");
  });

  it("refuses a second sendTurn while a turn is running, without a second prompt", async () => {
    const { gate, prompt } = gatedPrompt();
    const h = harness(provider, { prompt });
    const started = await Effect.runPromise(h.send());
    const exit = await Effect.runPromise(Effect.exit(h.send()));
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(error).toMatchObject({ _tag: "ProviderAdapterValidationError", failureClass: "busy" });
    expect(h.ctx.activeTurnId).toBe(started.turnId);
    expect(h.types()).toEqual(["turn.started"]);
    await Effect.runPromise(Deferred.succeed(gate, undefined).pipe(Effect.andThen(h.settled)));
    expect(prompt).toHaveBeenCalledOnce();
    expect(h.terminal()).toHaveLength(1);
  });

  it("publishes a prompt failure as exactly one failed turn and keeps the old model", async () => {
    const h = harness(provider, {
      prompt: () => Effect.fail(new EffectAcpErrors.AcpProcessExitedError({ code: 1 })),
    });
    const modelBefore = h.ctx.session.model;
    await Effect.runPromise(h.send().pipe(Effect.andThen(h.settled)));
    expect(h.types()).toEqual(["turn.started", "runtime.error", "turn.completed"]);
    // An exit after dispatch is `unsafe-to-replay`: a transport failure, not a provider answer.
    expect(h.events[1]?.payload).toMatchObject({ class: "transport_error" });
    expect(h.events[2]?.payload).toMatchObject({ state: "failed" });
    expect(h.ctx.activeTurnId).toBeUndefined();
    expect(h.ctx.session.status).toBe("ready");
    expect(h.ctx.session.model).toBe(modelBefore);
    // The session is free again: the next send starts a new turn.
    await Effect.runPromise(h.send().pipe(Effect.andThen(h.settled)));
    expect(h.terminal()).toHaveLength(2);
  });

  it("aborts without dispatching when Stop arrives before the prompt is sent", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const preparing = Effect.runSync(Deferred.make<void>());
    const prompt = vi.fn(() => Effect.succeed({ stopReason: "end_turn" } as never));
    const h = harness(provider, {
      prompt,
      getModeState: Deferred.succeed(preparing, undefined).pipe(
        Effect.andThen(Deferred.await(gate)),
        Effect.as(undefined),
      ),
    });
    h.ctx.interruptPending = true; // A stale Stop from an idle session is cleared by the send.
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(h.send());
        yield* Deferred.await(preparing);
        yield* h.interrupt();
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(fiber);
      }),
    );
    expect(prompt).not.toHaveBeenCalled();
    expect(h.types()).toEqual(["turn.started", "turn.aborted"]);
    expect(h.ctx.activeTurnId).toBeUndefined();
    expect(h.ctx.promptSettled).toBeUndefined();
  });

  it("ends a running turn as aborted, not failed, when the session is stopped", async () => {
    const { gate, prompt } = gatedPrompt();
    const h = harness(provider, { prompt });
    // Closing the session scope is what kills the agent: the in-flight prompt then fails.
    await Effect.runPromise(
      Scope.addFinalizer(
        h.ctx.scope,
        Deferred.fail(gate, new EffectAcpErrors.AcpProcessExitedError({ code: 1 })),
      ),
    );
    await Effect.runPromise(h.send().pipe(Effect.andThen(h.stop(h.ctx))));
    expect(h.types()).toEqual(["turn.started", "turn.aborted", "session.exited"]);
    expect(h.events[1]?.payload).toEqual({ reason: ACP_TURN_STOPPED_REASON });
    expect(h.ctx.turnFiber?.pollUnsafe()).toBeDefined();
    expect(h.ctx.activeTurnId).toBeUndefined();
    expect(h.sessions.size).toBe(0);
  });

  it("interrupts a prompt that outlives the stopped session, still ending the turn once", async () => {
    const { prompt } = gatedPrompt();
    const h = harness(provider, { prompt });
    await Effect.runPromise(h.send().pipe(Effect.andThen(h.stop(h.ctx))));
    expect(h.types()).toEqual(["turn.started", "turn.aborted", "session.exited"]);
    expect(h.ctx.turnFiber?.pollUnsafe()).toBeDefined();
  });
});
