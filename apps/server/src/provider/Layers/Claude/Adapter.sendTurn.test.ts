import { ApprovalRequestId } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { expect, vi } from "vitest";

import { makeApprovalTestHarness } from "./Adapter.approval.test.helpers.ts";
import { makeClaudeControlOperations } from "./Adapter.controls.ts";
import { makeClaudeEventRuntime } from "./Adapter.events.ts";
import { makeClaudeSendTurn } from "./Adapter.sendTurn.ts";
import { THREAD_ID } from "./Adapter.test.helpers.ts";
import { buildUserMessage } from "./Adapter.utils.message.ts";

const input = { threadId: THREAD_ID, input: "first", attachments: [] };

const makeDispatchHarness = Effect.fn("makeDispatchHarness")(function* (pause?: "build" | "start") {
  const { context } = yield* makeApprovalTestHarness();
  const sessions = new Map([[THREAD_ID, context]]);
  const runtime = yield* makeClaudeEventRuntime(sessions);
  const reached = yield* Deferred.make<void>();
  const resume = yield* Deferred.make<void>();
  const wait = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(resume)));
  const requireSession = () => Effect.succeed(context);
  const send = makeClaudeSendTurn({
    sessions,
    requireSession,
    events: {
      makeEventStamp: runtime.makeEventStamp,
      reserveTurnStart: (event, admitted) =>
        runtime
          .reserveTurnStart(event, admitted)
          .pipe(Effect.tap(() => (pause === "start" ? wait : Effect.void))),
    },
    completeTurn: () => Effect.die("Unexpected turn completion"),
    buildUserMessage: ({ input }) =>
      (pause === "build" ? wait : Effect.void).pipe(
        Effect.map(() => buildUserMessage({ sdkContent: [{ type: "text", text: input ?? "" }] })),
      ),
  });
  const { interruptTurn } = makeClaudeControlOperations({ requireSession });
  const drain = Effect.gen(function* () {
    yield* runtime.offerRuntimeEvent(sessions.get(THREAD_ID)!, {
      type: "session.exited",
      ...(yield* runtime.makeEventStamp()),
      provider: "claudeAgent",
      threadId: THREAD_ID,
      payload: { reason: "sentinel", exitKind: "graceful" },
      providerRefs: {},
    });
    return yield* runtime.stream.pipe(
      Stream.takeUntil((event) => event.type === "session.exited"),
      Stream.runCollect,
    );
  });
  return { context, sessions, runtime, reached, resume, send, interruptTurn, drain };
});

describe("Claude prompt admission", () => {
  it.effect("a rejected prompt offer publishes nothing and records no UUID or active state", () =>
    Effect.gen(function* () {
      const { context, send, drain } = yield* makeDispatchHarness();
      yield* Queue.shutdown(context.promptQueue);
      expect(yield* Effect.flip(send(input))).toMatchObject({
        _tag: "ProviderAdapterRequestError",
        method: "turn/start",
        notSubmitted: true,
      });
      assert.isUndefined(context.preparingTurn);
      assert.isUndefined(context.turnState);
      assert.isUndefined(context.session.activeTurnId);
      assert.equal(context.session.status, "ready");
      assert.equal(context.queuedUserMessageIds.size, 0);
      assert.deepEqual(
        (yield* drain).map((event) => event.type),
        ["session.exited"],
      );
    }),
  );

  it.effect("does not dispatch when the runtime event queue has closed", () =>
    Effect.gen(function* () {
      const { context, send, runtime } = yield* makeDispatchHarness();
      yield* runtime.shutdown;
      expect(yield* Effect.flip(send(input))).toMatchObject({ notSubmitted: true });
      assert.equal(Queue.sizeUnsafe(context.promptQueue), 0);
      assert.isUndefined(context.turnState);
    }),
  );

  it.effect(
    "only the preparing sender can enqueue; an overlap cannot interrupt or replace it",
    () =>
      Effect.gen(function* () {
        const { context, reached, resume, send, drain } = yield* makeDispatchHarness("build");
        const interrupt = vi.spyOn(context.query, "interrupt");
        const sender = yield* send(input).pipe(Effect.forkChild);
        yield* Deferred.await(reached);
        assert.equal(context.session.status, "ready");
        assert.isUndefined(context.turnState);
        const overlap = yield* Effect.flip(send({ ...input, input: "overlap" }));
        expect(overlap).not.toHaveProperty("notSubmitted", true);
        yield* Deferred.succeed(resume, undefined);
        const first = yield* Fiber.join(sender);
        assert.equal(context.session.activeTurnId, first.turnId);
        assert.equal(context.queuedUserMessageIds.size, 1);
        assert.equal(Queue.sizeUnsafe(context.promptQueue), 1);
        expect(yield* Queue.take(context.promptQueue)).toMatchObject({
          message: { message: { content: [{ type: "text", text: "first" }] } },
        });
        expect(interrupt).not.toHaveBeenCalled();
        assert.deepEqual(
          (yield* drain).map((event) => event.type),
          ["turn.started", "session.exited"],
        );
      }),
  );

  it.effect("does not certify SDK control failures and releases the preparation reservation", () =>
    Effect.gen(function* () {
      const { context, send } = yield* makeDispatchHarness();
      vi.spyOn(context.query, "setPermissionMode").mockRejectedValueOnce(new Error("timeout"));
      const error = yield* Effect.flip(send({ ...input, interactionMode: "plan" }));
      expect(error).toMatchObject({
        _tag: "ProviderAdapterRequestError",
        method: "turn/setPermissionMode",
      });
      expect(error).not.toHaveProperty("notSubmitted", true);
      assert.isUndefined(context.preparingTurn);
      assert.isUndefined(context.turnState);
      assert.equal(Queue.sizeUnsafe(context.promptQueue), 0);
      yield* send(input);
      assert.equal(Queue.sizeUnsafe(context.promptQueue), 1);
    }),
  );

  for (const change of ["stopped", "replaced", "pending interaction"] as const) {
    it.effect(`rechecks ownership after async preparation: ${change}`, () =>
      Effect.gen(function* () {
        const { context, sessions, reached, resume, send, drain } = yield* makeDispatchHarness(
          change === "replaced" ? "start" : "build",
        );
        const sender = yield* Effect.flip(send(input)).pipe(Effect.forkChild);
        yield* Deferred.await(reached);
        const replacement = (yield* makeApprovalTestHarness()).context;
        if (change === "stopped") context.stopped = true;
        if (change === "replaced") sessions.set(THREAD_ID, replacement);
        if (change === "pending interaction") {
          context.pendingApprovals.set(ApprovalRequestId.makeUnsafe("late"), {
            requestType: "command_execution_approval",
            decision: Deferred.makeUnsafe(),
          });
        }
        yield* Deferred.succeed(resume, undefined);
        const error = yield* Fiber.join(sender);
        if (change === "pending interaction") {
          expect(error).toMatchObject({ turnStartRefusal: { kind: "pending-interaction" } });
        }
        assert.isUndefined(context.turnState);
        assert.isUndefined(context.preparingTurn);
        assert.isUndefined(replacement.turnState);
        assert.equal(Queue.sizeUnsafe(context.promptQueue), 0);
        assert.equal(Queue.sizeUnsafe(replacement.promptQueue), 0);
        assert.deepEqual(
          (yield* drain).map((event) => event.type),
          ["session.exited"],
        );
      }),
    );
  }

  for (const cancellation of ["fiber", "interruptTurn"] as const) {
    it.effect(`discards a reserved event on ${cancellation} cancellation and permits a retry`, () =>
      Effect.gen(function* () {
        const { context, reached, resume, send, interruptTurn, drain } =
          yield* makeDispatchHarness("start");
        const interrupt = vi.spyOn(context.query, "interrupt");
        const sender = yield* send(input).pipe(Effect.result, Effect.forkChild);
        yield* Deferred.await(reached);
        if (cancellation === "fiber") yield* Fiber.interrupt(sender);
        else yield* interruptTurn(THREAD_ID);
        yield* Deferred.succeed(resume, undefined);
        if (cancellation === "interruptTurn")
          assert.equal((yield* Fiber.join(sender))._tag, "Failure");
        assert.isUndefined(context.preparingTurn);
        assert.isUndefined(context.turnState);
        assert.equal(Queue.sizeUnsafe(context.promptQueue), 0);
        expect(interrupt).not.toHaveBeenCalled();
        const next = yield* send({ ...input, input: "next" });
        assert.equal(Queue.sizeUnsafe(context.promptQueue), 1);
        const events = yield* drain;
        assert.deepEqual(
          events.map((event) => event.type),
          ["turn.started", "session.exited"],
        );
        assert.equal(events[0]?.turnId, next.turnId);
      }),
    );
  }
});
