import type { ProviderRuntimeEvent } from "@bigbud/contracts";
import { Effect } from "effect";
import { vi } from "vitest";

import { makePiAdapterMethods } from "./Adapter.methods.ts";
import { makeHandleStdoutEvent } from "./Adapter.stream.ts";
import type { ActivePiSession, PiSyntheticEventFn } from "./Adapter.types.ts";
import { asEventId, asThreadId, asTurnId } from "./Adapter.stream.test.helpers.ts";
import type { PiRpcStdoutMessage } from "./RpcProcess.ts";

const createdAt = "2026-12-23T12:00:00.000Z";
export const USER_TURN = asTurnId("turn-user");

export function makeHarness(options: { readonly settled?: boolean } = {}) {
  const events: ProviderRuntimeEvent[] = [];
  const emit = (batch: ReadonlyArray<ProviderRuntimeEvent>) =>
    Effect.sync(() => void events.push(...batch));
  let sequence = 0;
  const makeSyntheticEvent: PiSyntheticEventFn = (threadId, sessionEpoch, type, payload, extra) =>
    Effect.succeed({
      eventId: asEventId(`synthetic-${++sequence}`),
      provider: "pi",
      threadId,
      sessionEpoch,
      createdAt,
      ...(extra?.turnId ? { turnId: extra.turnId } : {}),
      type,
      payload,
    } as unknown as Extract<ProviderRuntimeEvent, { type: typeof type }>);
  const request = vi.fn(async () => ({ type: "response" as const, success: true }));
  const session: ActivePiSession = {
    process: {
      ...(options.settled ? { supportsAgentSettled: true } : {}),
      command: "pi",
      args: [],
      stderrTail: () => "",
      isAlive: () => true,
      onExit: () => () => undefined,
      request: request as unknown as ActivePiSession["process"]["request"],
      write: async () => undefined,
      subscribe: () => () => undefined,
      stop: async () => undefined,
    },
    threadId: asThreadId("thread-1"),
    sessionEpoch: 0,
    createdAt,
    runtimeMode: "full-access",
    providerRuntimeExecutionTargetId: "local",
    workspaceExecutionTargetId: "local",
    executionTargetId: "local",
    pendingUserInputs: new Map(),
    turns: [{ id: USER_TURN, items: [] }],
    unsubscribe: () => undefined,
    cwd: undefined,
    model: "sonnet",
    providerID: "anthropic",
    thinkingLevel: undefined,
    updatedAt: createdAt,
    lastError: undefined,
    agentRunning: false,
    activeTurnId: undefined,
    queuedTurnIds: [],
    pendingTurnEnd: undefined,
    completedTurnBoundary: undefined,
    lastUsage: undefined,
    sessionId: "pi-session-1",
    sessionFile: undefined,
    currentAssistantMessageId: undefined,
    currentToolOutputById: new Map(),
    currentToolInfoById: new Map(),
    lastPlanFingerprint: undefined,
  };
  const sessions = new Map([[session.threadId, session]]);
  const handle = makeHandleStdoutEvent({
    emit,
    makeEventStamp: () =>
      Effect.succeed({ eventId: asEventId(`pi-runtime-${++sequence}`), createdAt }),
    makeSyntheticEvent,
    runPromise: Effect.runPromise,
    sessions,
    writeNativeEvent: () => Effect.void,
  });
  const methods = makePiAdapterMethods({
    attachmentsDir: "/tmp",
    stateDir: "/tmp/bigbud-state",
    host: "127.0.0.1",
    port: 3773,
    emit,
    handleProcessExit: () => Effect.void,
    handleStdoutEvent: () => Effect.void,
    makeSyntheticEvent,
    runPromise: Effect.runPromise,
    serverSettings: { getSettings: Effect.die("unused") },
    sessions,
  });
  const feed = async (...messages: PiRpcStdoutMessage[]) => {
    for (const message of messages) await Effect.runPromise(handle(session, message));
  };
  const send = (input: string) =>
    Effect.runPromise(methods.sendTurn({ threadId: session.threadId, input } as never));
  return { events, session, request, methods, feed, send };
}

export const replyMessages = (text: string): PiRpcStdoutMessage[] => [
  { type: "message_start", message: { role: "assistant" } },
  {
    type: "message_update",
    message: { role: "assistant" },
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
  },
  { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } },
];

export const ofType = <T extends ProviderRuntimeEvent["type"]>(
  events: ProviderRuntimeEvent[],
  type: T,
) =>
  events.filter(
    (event): event is Extract<ProviderRuntimeEvent, { type: T }> => event.type === type,
  );
