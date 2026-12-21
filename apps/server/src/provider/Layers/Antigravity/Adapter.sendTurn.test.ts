import { ApprovalRequestId } from "@bigbud/contracts";
import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import { describe, expect, it, vi } from "vitest";

import { classifyTurnStartFailure } from "../../../orchestration/Layers/ProviderTurnFailureClassification.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { makeAcpSessionStop } from "../../acp/AcpSessionStop.ts";
import { ACP_TURN_STOPPED_REASON } from "../../acp/AcpTurnSettlement.ts";
import { ANTIGRAVITY_REFUSAL_DETAIL, type AntigravitySessionContext } from "./Adapter.helpers.ts";
import { interruptAntigravityTurn } from "./Adapter.interrupt.ts";
import { makeAntigravitySendTurnEffect } from "./Adapter.sendTurn.ts";
import {
  AGY_MODES,
  AGY_THREAD,
  fakeAgyProvider,
  makeAgyContext,
  makeAgyRuntime,
  recordEvents,
} from "./Adapter.test.helpers.ts";

function setup(overrides: Partial<AcpSessionRuntimeShape> = {}) {
  const acp = makeAgyRuntime(overrides);
  const ctx = makeAgyContext(acp);
  const recorder = recordEvents();
  const scope = Effect.runSync(Scope.make());
  /** Waits for the background prompt settlement that `sendTurn` leaves running. */
  const settled = Effect.suspend(() => (ctx.turnFiber ? Fiber.join(ctx.turnFiber) : Effect.void));
  const interrupt = (options: Partial<Parameters<typeof interruptAntigravityTurn>[0]> = {}) =>
    interruptAntigravityTurn({ ctx, stopSessionInternal: () => Effect.void, scope, ...options });
  const send = (
    input: {
      readonly text?: string;
      readonly interactionMode?: "plan" | "default";
      readonly model?: string;
    } = {},
  ) =>
    makeAntigravitySendTurnEffect(
      {
        fileSystem: {} as never,
        attachmentsDir: "/tmp/agy-attachments",
        nowIso: Effect.succeed("2026-12-21T00:00:00.000Z"),
        ...recorder,
        requireSession: () => Effect.succeed(ctx),
        turnScope: scope,
        provider: fakeAgyProvider().provider,
      },
      {
        threadId: AGY_THREAD,
        input: input.text ?? "hello",
        ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
        ...(input.model ? { modelSelection: { provider: "antigravity", model: input.model } } : {}),
      },
    );
  return { acp, ctx, recorder, send, settled, interrupt };
}

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
const terminalTypes = (types: ReadonlyArray<string>) =>
  types.filter((type) => type === "turn.completed" || type === "turn.aborted");

describe("Antigravity sendTurn", () => {
  it("emits turn.started then exactly one turn.completed", async () => {
    const { send, settled, recorder, ctx } = setup();
    await Effect.runPromise(send().pipe(Effect.andThen(settled)));
    expect(recorder.types()).toEqual(["turn.started", "turn.completed"]);
    expect(ctx.activeTurnId).toBeUndefined();
    expect(ctx.session.status).toBe("ready");
  });

  it("selects plan for the plan interaction mode and default after it", async () => {
    let current = "default";
    const setConfigOption = vi.fn((_: string, value: string | boolean) =>
      Effect.sync(() => {
        current = String(value);
      }).pipe(Effect.as({ configOptions: [] })),
    );
    const { send, settled } = setup({
      getModeState: Effect.sync(() => ({
        currentModeId: current,
        availableModes: [
          { id: "default", name: "Default" },
          { id: "accept-edits", name: "Accept edits" },
          { id: "auto", name: "Auto" },
          { id: "plan", name: "Plan" },
        ],
      })),
      setConfigOption,
    });
    await Effect.runPromise(send({ interactionMode: "plan" }).pipe(Effect.andThen(settled)));
    await Effect.runPromise(send({ interactionMode: "default" }).pipe(Effect.andThen(settled)));
    expect(setConfigOption.mock.calls).toEqual([
      ["mode", "plan"],
      ["mode", "default"],
    ]);
  });

  it("fails an unlisted model before the prompt as not submitted", async () => {
    const { send, acp, recorder } = setup();
    const exit = await Effect.runPromise(Effect.exit(send({ model: "not-a-model" })));
    const error = failure(exit) as { notSubmitted?: boolean; failureClass?: string };
    expect(error.notSubmitted).toBe(true);
    expect(classifyTurnStartFailure(error)).toBe("invalid-request");
    expect(acp.prompt).not.toHaveBeenCalled();
    expect(recorder.events).toEqual([]);
  });

  it("refuses while an interaction is pending", async () => {
    const { send, ctx, acp } = setup();
    ctx.pendingApprovals.set(ApprovalRequestId.make("pending-1"), {
      decision: Effect.runSync(Deferred.make()),
      kind: "execute",
    });
    const exit = await Effect.runPromise(Effect.exit(send()));
    expect(String(failure(exit))).toMatch(/pending approval or user-input/);
    expect(acp.prompt).not.toHaveBeenCalled();
  });

  it("refuses a dead agent as session-dead before dispatch", async () => {
    const { send, acp } = setup({ isAlive: Effect.succeed(false) });
    const exit = await Effect.runPromise(Effect.exit(send()));
    expect(classifyTurnStartFailure(failure(exit))).toBe("session-dead");
    expect(acp.prompt).not.toHaveBeenCalled();
  });

  it("returns once the turn has started, while the prompt is still running", async () => {
    const promptGate = Effect.runSync(Deferred.make<void>());
    const { send, settled, interrupt, recorder, ctx } = setup({
      prompt: vi.fn(() =>
        Deferred.await(promptGate).pipe(Effect.as({ stopReason: "cancelled" } as never)),
      ),
      cancel: Deferred.succeed(promptGate, undefined).pipe(Effect.asVoid),
    });
    // The reactor handles one command per thread at a time: Stop is only reachable after this.
    await Effect.runPromise(send());
    expect(recorder.types()).toEqual(["turn.started"]);
    expect(ctx.activeTurnId).toBeDefined();
    await Effect.runPromise(interrupt().pipe(Effect.andThen(settled)));
    expect(terminalTypes(recorder.types())).toEqual(["turn.completed"]);
    expect(JSON.stringify(recorder.events.at(-1))).toContain('"state":"cancelled"');
    expect(ctx.activeTurnId).toBeUndefined();
  });

  it("publishes a refusal as one failed turn with the quota detail", async () => {
    const { send, settled, recorder } = setup({
      prompt: vi.fn(() => Effect.succeed({ stopReason: "refusal" } as never)),
    });
    await Effect.runPromise(send().pipe(Effect.andThen(settled)));
    expect(recorder.types()).toEqual(["turn.started", "runtime.error", "turn.completed"]);
    expect(recorder.events.at(-1)?.payload).toEqual({
      state: "failed",
      errorMessage: ANTIGRAVITY_REFUSAL_DETAIL,
    });
  });

  it("publishes a prompt failure as one failed turn and keeps the previous model", async () => {
    const { send, settled, recorder, ctx } = setup({
      prompt: vi.fn(() => Effect.fail(new EffectAcpErrors.AcpProcessExitedError({}))),
    });
    await Effect.runPromise(send({ model: "gemini-4-hydrogen" }).pipe(Effect.andThen(settled)));
    expect(recorder.types()).toEqual(["turn.started", "runtime.error", "turn.completed"]);
    expect(recorder.events[1]?.payload).toMatchObject({ class: "transport_error" });
    expect(JSON.stringify(recorder.events.at(-1))).toContain('"state":"failed"');
    expect(ctx.activeTurnId).toBeUndefined();
    expect(ctx.session.model).toBeUndefined();
  });

  it("writes the turn's model to the session once the turn succeeds", async () => {
    const { send, settled, ctx } = setup();
    await Effect.runPromise(send().pipe(Effect.andThen(settled)));
    // The fake agent reports `gemini-helium` as the model in effect.
    expect(ctx.session.model).toBe("gemini-helium");
  });

  it("refuses a second send while a turn is running", async () => {
    const promptGate = Effect.runSync(Deferred.make<void>());
    const { send, settled, acp } = setup({
      prompt: vi.fn(() => Deferred.await(promptGate).pipe(Effect.as({} as never))),
    });
    await Effect.runPromise(send());
    const error = failure(await Effect.runPromise(Effect.exit(send())));
    expect(classifyTurnStartFailure(error)).toBe("busy");
    await Effect.runPromise(Deferred.succeed(promptGate, undefined).pipe(Effect.andThen(settled)));
    expect(acp.prompt).toHaveBeenCalledOnce();
  });

  it("ends a running turn as aborted, not failed, when the session is stopped", async () => {
    const promptGate = Effect.runSync(Deferred.make<void, EffectAcpErrors.AcpError>());
    const { send, recorder, ctx } = setup({
      prompt: vi.fn(() => Deferred.await(promptGate).pipe(Effect.as({} as never))),
    });
    // Closing the session scope is what kills agy: the in-flight prompt then fails.
    Effect.runSync(
      Scope.addFinalizer(
        ctx.scope,
        Deferred.fail(promptGate, new EffectAcpErrors.AcpProcessExitedError({})),
      ),
    );
    const stop = makeAcpSessionStop<AntigravitySessionContext>({
      provider: "antigravity",
      sessions: new Map([[ctx.threadId, ctx]]),
      settlePending: () => Effect.void,
      offerRuntimeEvent: recorder.offerRuntimeEvent,
      makeEventStamp: recorder.makeEventStamp,
    });
    await Effect.runPromise(send().pipe(Effect.andThen(stop(ctx))));
    expect(recorder.types()).toEqual(["turn.started", "turn.aborted", "session.exited"]);
    expect(recorder.events[1]?.payload).toEqual({ reason: ACP_TURN_STOPPED_REASON });
    expect(ctx.turnFiber?.pollUnsafe()).toBeDefined();
  });

  it("ends the resume guard at the first bigbud prompt", async () => {
    const { send, settled, ctx } = setup();
    ctx.awaitingFirstPrompt = true;
    await Effect.runPromise(send().pipe(Effect.andThen(settled)));
    expect(ctx.awaitingFirstPrompt).toBe(false);
  });
});

describe("Antigravity interrupt", () => {
  it("settles a pending approval as cancelled and sends session/cancel", async () => {
    const cancel = vi.fn();
    const { ctx, interrupt } = setup({ cancel: Effect.sync(cancel) });
    const decision = Effect.runSync(Deferred.make<"accept" | "cancel">());
    ctx.pendingApprovals.set(ApprovalRequestId.make("a"), {
      decision: decision as never,
      kind: "execute",
    });
    const answers = Effect.runSync(Deferred.make<Record<string, unknown>>());
    ctx.pendingUserInputs.set(ApprovalRequestId.make("q"), { answers: answers as never });
    await Effect.runPromise(interrupt());
    expect(Effect.runSync(Deferred.await(decision))).toBe("cancel");
    expect(Effect.runSync(Deferred.await(answers))).toEqual({});
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("aborts without dispatching when Stop arrives before the prompt is sent", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const preparing = Effect.runSync(Deferred.make<void>());
    const { send, settled, interrupt, ctx, recorder, acp } = setup({
      getModeState: Deferred.succeed(preparing, undefined).pipe(
        Effect.andThen(Deferred.await(gate)),
        Effect.as(AGY_MODES),
      ),
    });
    ctx.interruptPending = true; // A stale Stop from an idle session is cleared by the send.
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(send());
        yield* Deferred.await(preparing);
        yield* interrupt();
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(fiber);
      }),
    );
    expect(acp.prompt).not.toHaveBeenCalled();
    expect(recorder.types()).toEqual(["turn.started", "turn.aborted"]);
    expect(ctx.activeTurnId).toBeUndefined();
    expect(ctx.promptSettled).toBeUndefined();
    // The next send is not affected by the earlier Stop.
    await Effect.runPromise(send().pipe(Effect.andThen(settled)));
    expect(acp.prompt).toHaveBeenCalledOnce();
  });

  it("stops the process when the prompt does not settle within the bound", async () => {
    const promptGate = Effect.runSync(Deferred.make<void, EffectAcpErrors.AcpError>());
    const { send, settled, interrupt, recorder } = setup({
      prompt: vi.fn(() => Deferred.await(promptGate).pipe(Effect.as({} as never))),
    });
    const stopSessionInternal = vi.fn((session: AntigravitySessionContext) =>
      Effect.sync(() => {
        session.stopped = true;
      }).pipe(
        Effect.andThen(Deferred.fail(promptGate, new EffectAcpErrors.AcpProcessExitedError({}))),
        Effect.asVoid,
      ),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* send();
        // Returns right after `session/cancel`; the watchdog stops the process later.
        yield* interrupt({ stopSessionInternal, settleTimeout: "20 millis" });
        expect(stopSessionInternal).not.toHaveBeenCalled();
        yield* settled;
      }),
    );
    expect(stopSessionInternal).toHaveBeenCalledOnce();
    expect(terminalTypes(recorder.types())).toEqual(["turn.aborted"]);
  });
});
