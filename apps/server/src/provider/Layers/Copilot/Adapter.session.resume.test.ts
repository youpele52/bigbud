import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@bigbud/contracts";
import type {
  CopilotClient,
  CreateSessionOptions,
  ResumeSessionOptions,
  SessionEvent,
} from "@microsoft/copilot-sdk";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import { vi } from "vitest";

import {
  getThreadOrchestrationToolDispatcher,
  setThreadOrchestrationToolDispatcher,
} from "../../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { CopilotAdapter } from "../../Services/Copilot/Adapter.ts";
import { makeCopilotAdapterLive } from "./Adapter.ts";

const THREAD_ID = ThreadId.make("copilot-resume");

function makeFakeSession(sessionId: string) {
  return {
    sessionId,
    on: (_handler: (event: SessionEvent) => void) => () => {},
    send: vi.fn(async () => "message"),
    setModel: async () => {},
    abort: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
  };
}

function setup(resumeError?: Error) {
  const root = mkdtempSync(path.join(os.tmpdir(), "copilot-resume-"));
  const created: CreateSessionOptions[] = [];
  const resumed: Array<{ sessionId: string; options: ResumeSessionOptions }> = [];
  const sessions: Array<ReturnType<typeof makeFakeSession>> = [];
  const stop = vi.fn(async (): Promise<Error[]> => []);
  const forceStop = vi.fn(async () => {});
  const layer = makeCopilotAdapterLive({
    clientFactory: () =>
      ({
        createSession: async (options: CreateSessionOptions) => {
          created.push(options);
          sessions.push(makeFakeSession(`fresh-${sessions.length}`));
          return sessions.at(-1);
        },
        resumeSession: async (sessionId: string, options: ResumeSessionOptions) => {
          resumed.push({ sessionId, options });
          if (resumeError) throw resumeError;
          sessions.push(makeFakeSession(sessionId));
          return sessions.at(-1);
        },
        stop,
        forceStop,
      }) as unknown as CopilotClient,
  }).pipe(
    Layer.provideMerge(ServerConfig.layerTest(root, { prefix: "copilot-resume-" })),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(NodeServices.layer),
  );
  const start = (resumeCursor?: { sessionId: string }) =>
    Effect.gen(function* () {
      const previous = getThreadOrchestrationToolDispatcher();
      const unused = () => Effect.die(new Error("Orchestration tools must not run in this test"));
      setThreadOrchestrationToolDispatcher({
        rename: unused,
        archive: unused,
        getStatus: unused,
        listPinned: unused,
        setPinned: unused,
        computerUse: unused,
        browser: unused,
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          setThreadOrchestrationToolDispatcher(previous);
          rmSync(root, { recursive: true, force: true });
        }),
      );
      const adapter = yield* CopilotAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "copilot",
        runtimeMode: "approval-required",
        ...(resumeCursor ? { resumeCursor } : {}),
      });
      return { adapter, session };
    });
  return { layer, start, created, resumed, sessions, stop, forceStop };
}

describe("CopilotAdapter resume (SDK v2)", () => {
  it.effect("re-supplies callbacks and tools when resuming a saved session", () => {
    const { layer, start, created, resumed } = setup();
    return Effect.gen(function* () {
      const { session } = yield* start({ sessionId: "saved" });
      expect(created).toHaveLength(0);
      expect(resumed[0]?.sessionId).toBe("saved");
      const options = resumed[0]!.options;
      expect(options.permissions?.onRequest).toBeTypeOf("function");
      expect(options.interaction?.onUserInputRequest).toBeTypeOf("function");
      expect(options.events).toEqual({ streaming: true });
      expect(options.tools?.definitions?.length).toBeGreaterThan(0);
      expect(session.resumeCursor).toEqual({ sessionId: "saved" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("renews a session the runtime no longer knows (Gate B fallback)", () => {
    const { layer, start, created, resumed } = setup(new Error("Session not found: saved"));
    return Effect.gen(function* () {
      const { session } = yield* start({ sessionId: "saved" });
      expect(resumed).toHaveLength(1);
      expect(created).toHaveLength(1);
      expect(created[0]!.permissions?.onRequest).toBeTypeOf("function");
      expect(session.resumeCursor).toEqual({ sessionId: "fresh-0" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps other resume failures as start failures", () => {
    const { layer, start, created, stop } = setup(new Error("runtime unavailable"));
    return Effect.gen(function* () {
      const failure = yield* start({ sessionId: "saved" }).pipe(Effect.flip);
      expect(String(failure)).toContain("runtime unavailable");
      expect(created).toHaveLength(0);
      expect(stop).toHaveBeenCalled();
    }).pipe(Effect.provide(layer));
  });
});

/** Drains the already-queued adapter events without waiting for more. */
const queuedEventTypes = (adapter: Effect.Success<typeof CopilotAdapter>) =>
  Effect.gen(function* () {
    const types: string[] = [];
    const fiber = yield* Effect.forkChild(
      Stream.runForEach(adapter.streamEvents, (event) => Effect.sync(() => types.push(event.type))),
    );
    for (let index = 0; index < 10; index++) yield* Effect.yieldNow;
    yield* Fiber.interrupt(fiber);
    return types;
  });

const sendTurn = (adapter: Effect.Success<typeof CopilotAdapter>) =>
  adapter.sendTurn({ threadId: THREAD_ID, input: "Run the build", attachments: [] });

describe("CopilotAdapter interrupt (SDK v2 abort errors)", () => {
  it.effect("stops the session when abort is rejected, so the turn cannot keep running", () => {
    const { layer, start, sessions, stop } = setup();
    return Effect.gen(function* () {
      const { adapter } = yield* start();
      yield* sendTurn(adapter);
      sessions[0]!.abort.mockRejectedValueOnce(new Error("JSON-RPC: abort failed"));
      yield* adapter.interruptTurn(THREAD_ID);
      expect(sessions[0]!.disconnect).toHaveBeenCalled();
      expect(stop).toHaveBeenCalled();
      expect(yield* adapter.hasSession(THREAD_ID)).toBe(false);
      const exited = yield* Stream.runHead(
        Stream.filter(adapter.streamEvents, (event) => event.type === "session.exited"),
      );
      expect(exited).toMatchObject({
        value: { payload: { recoverable: true, exitKind: "error" } },
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("still tears down when abort and disconnect both fail on a dead connection", () => {
    const { layer, start, sessions, stop, forceStop } = setup();
    return Effect.gen(function* () {
      const { adapter } = yield* start();
      yield* sendTurn(adapter);
      sessions[0]!.abort.mockRejectedValueOnce(new Error("JSON-RPC: connection closed"));
      sessions[0]!.disconnect.mockRejectedValueOnce(new Error("JSON-RPC: connection closed"));
      stop.mockRejectedValueOnce(new Error("runtime.shutdown failed"));
      yield* adapter.interruptTurn(THREAD_ID);
      expect(stop).toHaveBeenCalledOnce();
      expect(forceStop).toHaveBeenCalledOnce();
      expect(yield* adapter.hasSession(THREAD_ID)).toBe(false);
      const types = yield* queuedEventTypes(adapter);
      expect(types.filter((type) => type === "session.exited")).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the session when abort fails after the turn already finished", () => {
    const { layer, start, sessions, stop } = setup();
    return Effect.gen(function* () {
      const { adapter } = yield* start();
      sessions[0]!.abort.mockRejectedValueOnce(new Error("JSON-RPC: no active turn"));
      yield* adapter.interruptTurn(THREAD_ID);
      expect(sessions[0]!.disconnect).not.toHaveBeenCalled();
      expect(stop).not.toHaveBeenCalled();
      expect(yield* adapter.hasSession(THREAD_ID)).toBe(true);
      const types = yield* queuedEventTypes(adapter);
      expect(types).not.toContain("session.exited");
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the session when abort succeeds", () => {
    const { layer, start, sessions, stop } = setup();
    return Effect.gen(function* () {
      const { adapter } = yield* start();
      yield* adapter.interruptTurn(THREAD_ID);
      expect(sessions[0]!.abort).toHaveBeenCalledOnce();
      expect(stop).not.toHaveBeenCalled();
      expect(yield* adapter.hasSession(THREAD_ID)).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});
