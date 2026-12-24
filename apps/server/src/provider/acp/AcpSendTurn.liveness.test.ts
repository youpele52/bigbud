import { EventId, ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Effect, Fiber, Scope } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import { describe, expect, it } from "vitest";

import { classifyTurnStartFailure } from "../../orchestration/Layers/ProviderTurnFailureClassification.ts";
import { makeSendTurnEffect as makeCursorSendTurn } from "../Layers/Cursor/Adapter.sendTurn.ts";
import { makeSendTurnEffect as makeDevinSendTurn } from "../Layers/Devin/Adapter.sendTurn.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";
import { initialAcpTurnState, type AcpTurnState } from "./AcpTurnSettlement.ts";

const NOW = "2026-10-15T10:00:00.000Z";
const ADAPTERS = [
  ["cursor", makeCursorSendTurn],
  ["devin", makeDevinSendTurn],
] as const;

function harness(provider: "cursor" | "devin", alive: boolean) {
  const threadId = ThreadId.make(`thread-${provider}-liveness`);
  const acp = {
    ...createFakeAcpSessionRuntime(),
    isAlive: Effect.succeed(alive),
    prompt: () => Effect.fail(new EffectAcpErrors.AcpProcessExitedError({ code: 1 })),
  };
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
    scope: {},
    acp,
    notificationFiber: undefined,
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    turns: [],
    lastPlanFingerprint: undefined,
    activeTurnId: undefined,
    ...initialAcpTurnState(),
    stopped: false,
  };
  const events: ProviderRuntimeEvent[] = [];
  const deps = {
    fileSystem: { readFile: () => Effect.die("unused") } as never,
    attachmentsDir: "/tmp",
    nowIso: Effect.succeed(NOW),
    makeEventStamp: () =>
      Effect.succeed({ eventId: EventId.make(`evt-${events.length + 1}`), createdAt: NOW }),
    offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.sync(() => void events.push(event)),
    requireSession: () => Effect.succeed(ctx as never),
    turnScope: Effect.runSync(Scope.make()),
  };
  /** Waits for the background prompt settlement that `sendTurn` leaves running. */
  const settled = Effect.suspend(() => {
    const fiber = (ctx as AcpTurnState).turnFiber;
    return fiber ? Fiber.join(fiber) : Effect.void;
  });
  return { threadId, deps, events, settled };
}

describe("ACP turn start when the agent process already exited", () => {
  it.each(ADAPTERS)(
    "%s: an exit observed before dispatch is session-dead and the turn never starts",
    async (provider, makeSendTurn) => {
      const { threadId, deps, events } = harness(provider, false);
      const error = await Effect.runPromise(
        Effect.flip(makeSendTurn(deps, { threadId, input: "hello", attachments: [] })),
      );
      expect(classifyTurnStartFailure(error)).toBe("session-dead");
      expect(events.map((event) => event.type)).not.toContain("turn.started");
    },
  );

  it.each(ADAPTERS)(
    "%s: an exit observed after the prompt was dispatched fails the started turn, never the send",
    async (provider, makeSendTurn) => {
      const { threadId, deps, events, settled } = harness(provider, true);
      // `sendTurn` has already returned, so nothing can auto-resend the message.
      const started = await Effect.runPromise(
        makeSendTurn(deps, { threadId, input: "hello", attachments: [] }).pipe(
          Effect.tap(() => settled),
        ),
      );
      expect(events.map((event) => event.type)).toEqual([
        "turn.started",
        "runtime.error",
        "turn.completed",
      ]);
      expect(events[1]?.payload).toMatchObject({ class: "transport_error" });
      expect(events[2]).toMatchObject({ turnId: started.turnId, payload: { state: "failed" } });
    },
  );
});
