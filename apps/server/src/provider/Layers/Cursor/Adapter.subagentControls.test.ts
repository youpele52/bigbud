/**
 * Grok Build subagent Stop and resume through the Cursor adapter layer
 * (`providerSubagentEvent` snapshots), with the live capture's frame order.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vitest";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import {
  grokFrames,
  makeGrokHarness,
  rootSessionOf,
} from "../../acp/GrokBuildAcpExtension.subagents.test.helpers.ts";
import { CursorAdapter } from "../../Services/Cursor/Adapter.ts";
import { makeCursorAdapterLive } from "./Adapter.ts";
import { CURSOR_RESUME_VERSION } from "./Adapter.helpers.ts";

const runtime = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("../../acp/CursorAcpSupport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../acp/CursorAcpSupport.ts")>()),
  makeCursorAcpRuntime: () => Effect.succeed(runtime.current),
}));
vi.mock("./Provider.host.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./Provider.host.ts")>()),
  resolveCursorHost: () => Effect.succeed("grok-unified"),
}));

const threadId = ThreadId.make("cursor-subagent-controls");
const frames = grokFrames("cancel");
const root = rootSessionOf(frames);
const spawned = frames[1]!;
const childId = spawned.params.update.child_session_id as string;

const layer = makeCursorAdapterLive().pipe(
  Layer.provideMerge(ServerConfig.layerTest("/tmp/bigbud-cursor-subagents", "/tmp")),
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(NodeServices.layer),
);

const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));

const start = Effect.fn("startCursorSubagentSession")(function* (
  reply: (method: string) => unknown,
  options: { readonly resume?: boolean } = {},
) {
  const harness = makeGrokHarness(root, { reply });
  runtime.current = harness.acp;
  const adapter = yield* CursorAdapter;
  const events: Array<ProviderRuntimeEvent> = [];
  yield* Stream.runForEach(adapter.streamEvents, (event) =>
    Effect.sync(() => void events.push(event)),
  ).pipe(Effect.forkScoped);
  yield* settle;
  yield* adapter.startSession({
    threadId,
    provider: "cursor",
    cwd: "/tmp",
    runtimeMode: "approval-required",
    ...(options.resume
      ? { resumeCursor: { schemaVersion: CURSOR_RESUME_VERSION, sessionId: root } }
      : {}),
  });
  const feed = (...indexes: ReadonlyArray<number>) =>
    Effect.promise(async () => {
      for (const index of indexes) await harness.feed(frames[index]!);
    }).pipe(Effect.andThen(settle));
  const published = () => events.filter((event) => /^(turn\.|item\.|content\.)/.test(event.type));
  const warnings = () => events.filter((event) => event.type === "runtime.warning");
  return { harness, adapter, events, feed, published, warnings };
});

/** The background child is running and the user's prompt has returned. */
const spawnBackground = Effect.fn("spawnBackgroundChild")(function* (
  session: Effect.Success<ReturnType<typeof start>>,
) {
  session.harness.routing.notePromptStarted();
  yield* session.feed(1, 3, 4);
  session.harness.routing.notePromptReturned("end_turn");
  yield* settle;
});

describe("Cursor adapter subagent controls", () => {
  it.effect("opens no turn after Stop, though the child reports before its cancel reply", () =>
    Effect.gen(function* () {
      let feedAborted: Effect.Effect<void> = Effect.void;
      const session = yield* start(() =>
        Effect.suspend(() => feedAborted).pipe(Effect.as(frames[7]!.result)),
      );
      yield* spawnBackground(session);
      feedAborted = session.feed(6);
      yield* session.adapter.interruptTurn(threadId);
      // The child ends, then Grok wakes itself to reply.
      yield* session.feed(8, 9, 10, 11);
      expect(session.harness.requests).toHaveLength(1);
      expect(session.published()).toEqual([]);
      // A second Stop, with no child left, must not forget the one the first cancelled.
      yield* session.adapter.interruptTurn(threadId);
      yield* session.feed(6, 10, 11);
      expect(session.published()).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops one subagent, and fails when the cancel times out", () =>
    Effect.gen(function* () {
      let answer: unknown = frames[7]!.result;
      const session = yield* start(() => answer);
      yield* spawnBackground(session);
      yield* session.adapter.stopSubagent!(threadId, childId);
      expect(session.harness.requests).toEqual([
        { method: "_x.ai/subagent/cancel", payload: { sessionId: root, subagentId: childId } },
      ]);
      answer = Effect.never;
      const pending = yield* session.adapter.stopSubagent!(threadId, childId).pipe(
        Effect.flip,
        Effect.forkChild,
      );
      yield* settle;
      yield* TestClock.adjust("5 seconds");
      expect(yield* Fiber.join(pending)).toMatchObject({
        detail: "Grok did not confirm that the subagent stopped.",
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops the thread's subagents and warns once when a cancel times out", () =>
    Effect.gen(function* () {
      const session = yield* start(() => Effect.never);
      yield* spawnBackground(session);
      const pending = yield* session.adapter.stopThreadSubagents!(threadId, [
        { nativeId: childId } as never,
      ]).pipe(Effect.forkChild);
      yield* settle;
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(pending);
      yield* settle;
      expect(session.warnings()).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("shows the reply of a child restored on resume that ends before any send", () =>
    Effect.gen(function* () {
      const session = yield* start(() => frames[5]!.result, { resume: true });
      yield* session.feed(8, 10, 11);
      const turns = session.events.filter((event) => event.type.startsWith("turn."));
      expect(turns.map((event) => event.type)).toEqual(["turn.started", "turn.completed"]);
      expect(turns[1]?.payload).toMatchObject({ state: "completed" });
      expect(session.published().some((event) => event.type === "content.delta")).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
