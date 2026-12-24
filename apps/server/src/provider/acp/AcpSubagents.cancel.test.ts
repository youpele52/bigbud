import { Effect, Fiber, Queue } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";

import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import { makeAcpRuntimeSubagentRouting } from "./AcpSessionRuntime.subagents.ts";
import { PARENT } from "./AcpSubagents.test.helpers.ts";

/** Routing whose child cancels never answer; `sent` records the order they were issued. */
const harness = Effect.gen(function* () {
  const queue = yield* Queue.unbounded<AcpParsedSessionEvent>();
  const sent: Array<string> = [];
  const routing = makeAcpRuntimeSubagentRouting({
    enabled: true,
    queue,
    rootSessionId: Effect.succeed(PARENT),
    handleRoot: () => Effect.void,
    cancelSession: () => Effect.void,
    cancelChild: (sessionId) =>
      Effect.sync(() => void sent.push(sessionId)).pipe(Effect.andThen(Effect.never)),
  });
  const announce = (childSessionId: string, parentSessionId = PARENT) =>
    routing.subagents.applyVendorSubagent({
      childSessionId,
      parentSessionId,
      patch: { cancellable: true, state: { state: "running" } },
      rawPayload: {},
    });
  return { routing, sent, announce };
});

describe("ACP subagent cancel deadline", () => {
  it.effect("cancels one depth together and gives up at one overall deadline", () =>
    Effect.gen(function* () {
      const h = yield* harness;
      yield* h.announce("a");
      yield* h.announce("b");
      yield* h.announce("nested-1", "a");
      yield* h.announce("nested-2", "b");
      const fiber = yield* h.routing.subagents.cancelLive().pipe(Effect.forkChild);
      yield* TestClock.adjust("1 millis");
      // Both deepest children are asked at once; their parents wait for them.
      expect(h.sent).toEqual(["nested-1", "nested-2"]);
      yield* TestClock.adjust("8 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result.cancelled).toEqual([]);
      expect(result.unconfirmed.map((child) => child.sessionId).toSorted()).toEqual([
        "a",
        "b",
        "nested-1",
        "nested-2",
      ]);
    }),
  );
});
