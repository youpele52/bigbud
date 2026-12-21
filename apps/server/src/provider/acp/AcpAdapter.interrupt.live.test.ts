/**
 * Stop through the whole Devin and Cursor adapter layers (not only the shared ACP helpers):
 * `sendTurn` returns while the prompt is still running, `interruptTurn` reaches the agent as
 * `session/cancel`, and the turn ends with exactly one cancelled `turn.completed`.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Deferred, Effect, Fiber, Layer, type Scope, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { describe, expect, it, vi } from "vitest";

import { ServerConfig } from "../../startup/config.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { makeCursorAdapterLive } from "../Layers/Cursor/Adapter.ts";
import { makeDevinAdapterLive } from "../Layers/Devin/Adapter.ts";
import { CursorAdapter, type CursorAdapterShape } from "../Services/Cursor/Adapter.ts";
import { DevinAdapter } from "../Services/Devin/Adapter.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";

const agent = vi.hoisted(() => ({ cancels: 0, gate: undefined as unknown }));

/** A prompt that runs until `session/cancel`, then reports `cancelled` like a real agent. */
function makeCancellableRuntime() {
  const gate = Effect.runSync(Deferred.make<void>());
  agent.gate = gate;
  return {
    ...createFakeAcpSessionRuntime(),
    prompt: vi.fn(() => Deferred.await(gate).pipe(Effect.as({ stopReason: "cancelled" } as never))),
    cancel: Effect.sync(() => void agent.cancels++).pipe(
      Effect.andThen(Deferred.succeed(gate, undefined)),
      Effect.asVoid,
    ),
  };
}

vi.mock("./CursorAcpSupport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./CursorAcpSupport.ts")>()),
  makeCursorAcpRuntime: () => Effect.succeed(makeCancellableRuntime()),
}));
vi.mock("./DevinAcpSupport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./DevinAcpSupport.ts")>()),
  makeDevinAcpRuntime: () => Effect.succeed(makeCancellableRuntime()),
}));

const environment = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "bigbud-acp-interrupt-" }),
  ServerSettingsService.layerTest(),
  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, {} as never),
).pipe(Layer.provideMerge(NodeServices.layer));

type AdapterUnderTest = Pick<
  CursorAdapterShape,
  "startSession" | "sendTurn" | "interruptTurn" | "listSessions" | "stopSession" | "streamEvents"
>;
type Body = (service: AdapterUnderTest) => Effect.Effect<void, unknown, Scope.Scope>;

const cases = [
  {
    provider: "cursor" as const,
    run: (body: Body) =>
      Effect.flatMap(Effect.service(CursorAdapter), body).pipe(
        Effect.scoped,
        Effect.provide(makeCursorAdapterLive().pipe(Layer.provideMerge(environment))),
      ),
  },
  {
    provider: "devin" as const,
    run: (body: Body) =>
      Effect.flatMap(Effect.service(DevinAdapter), (service) => body(service)).pipe(
        Effect.scoped,
        Effect.provide(makeDevinAdapterLive().pipe(Layer.provideMerge(environment))),
      ),
  },
];

describe("ACP adapter Stop through the full adapter layer", () => {
  it.each(cases)("$provider: Stop cancels a running turn", async ({ provider, run }) => {
    agent.cancels = 0;
    const threadId = ThreadId.make(`thread-${provider}-interrupt`);
    const terminal = (event: ProviderRuntimeEvent) =>
      event.type === "turn.completed" || event.type === "turn.aborted";

    await Effect.runPromise(
      run((service) =>
        Effect.gen(function* () {
          const events: Array<ProviderRuntimeEvent> = [];
          const collector = yield* service.streamEvents.pipe(
            Stream.filter((event) => event.threadId === threadId),
            Stream.runForEach((event) => Effect.sync(() => void events.push(event))),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          yield* service.startSession({
            threadId,
            provider,
            cwd: process.cwd(),
            runtimeMode: "approval-required",
          });
          const turn = yield* service.sendTurn({ threadId, input: "long task" });

          // Returned while the agent is still working: nothing terminal yet, the turn is live.
          const running = (yield* service.listSessions()).find((s) => s.threadId === threadId);
          expect(running?.activeTurnId).toBe(turn.turnId);
          expect(events.filter(terminal)).toEqual([]);

          yield* service.interruptTurn(threadId, turn.turnId);
          expect(agent.cancels).toBe(1);
          while (!events.some(terminal)) yield* Effect.sleep("5 millis");

          expect(
            events.filter(terminal).map((e) => [e.type, (e.payload as { state?: string }).state]),
          ).toEqual([["turn.completed", "cancelled"]]);
          const idle = (yield* service.listSessions()).find((s) => s.threadId === threadId);
          expect(idle?.activeTurnId).toBeUndefined();

          yield* service.stopSession(threadId);
          yield* Fiber.interrupt(collector);
        }),
      ),
    );
  });
});
