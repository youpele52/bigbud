import { Effect, Fiber, Queue, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import type { AcpParsedSessionEvent, AcpToolCallState } from "./AcpRuntimeModel.ts";
import { makeAcpRootWork } from "./AcpSessionRuntime.rootWork.ts";
import type { AcpAssistantSegmentState } from "./AcpSessionRuntime.sessionUpdate.ts";

describe("ACP root work drain", () => {
  it("gives up on a full queue within the drain timeout, even uninterruptibly", async () => {
    const program = Effect.gen(function* () {
      const queue = yield* Queue.bounded<AcpParsedSessionEvent>(1);
      yield* Queue.offer(queue, { _tag: "OutOfTurnActivity" });
      const rootWork = makeAcpRootWork({
        queue,
        assistantSegmentRef: yield* Ref.make<AcpAssistantSegmentState>({
          nextSegmentIndex: 1,
          activeItemId: "item",
        }),
        toolCallsRef: yield* Ref.make(new Map<string, AcpToolCallState>()),
      });
      const fiber = yield* rootWork
        .endAssistantSegment(Effect.succeed("settled"))
        .pipe(Effect.uninterruptible, Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      return yield* Fiber.join(fiber);
    });
    expect(await Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())))).toBe(
      "settled",
    );
  });
});
