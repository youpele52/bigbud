/**
 * A fake ACP runtime with the real root update handler, subagent routing and event queue, plus
 * a Devin session context, for provider-initiated turn tests.
 */
import { EventId, ThreadId, type ProviderRuntimeEvent } from "@bigbud/contracts";
import { Effect, Exit, Queue, Ref, Scope } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { DevinSessionContext } from "../Layers/Devin/Adapter.helpers.ts";
import { forkNotificationFiber } from "../Layers/Devin/Adapter.startSession.events.ts";
import type {
  AcpParsedSessionEvent,
  AcpSessionModeState,
  AcpToolCallState,
} from "./AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import { acpEventStream, bindAcpRootWork, makeAcpRootWork } from "./AcpSessionRuntime.rootWork.ts";
import {
  handleSessionUpdate,
  type AcpAssistantSegmentState,
} from "./AcpSessionRuntime.sessionUpdate.ts";
import { makeAcpRuntimeSubagentRouting } from "./AcpSessionRuntime.subagents.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";
import { PARENT } from "./AcpSubagents.test.helpers.ts";
import { initialAcpTurnState } from "./AcpTurnSettlement.ts";

const THREAD_ID = ThreadId.make("thread-provider-turns");
const NOW = "2026-12-23T00:00:00.000Z";

export function makeProviderTurnHarness() {
  const queue = Effect.runSync(Queue.unbounded<AcpParsedSessionEvent>());
  const modeStateRef = Effect.runSync(Ref.make<AcpSessionModeState | undefined>(undefined));
  const toolCallsRef = Effect.runSync(Ref.make(new Map<string, AcpToolCallState>()));
  const assistantSegmentRef = Effect.runSync(
    Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 }),
  );
  const routing = makeAcpRuntimeSubagentRouting({
    enabled: true,
    queue,
    rootSessionId: Effect.succeed(PARENT),
    handleRoot: (params) =>
      handleSessionUpdate({ queue, modeStateRef, toolCallsRef, assistantSegmentRef, params }),
    cancelSession: () => Effect.void,
  });
  const base = createFakeAcpSessionRuntime();
  const rootWork = makeAcpRootWork({ queue, assistantSegmentRef, toolCallsRef });
  const acp: AcpSessionRuntimeShape = {
    ...base,
    getEvents: () => acpEventStream(queue),
    rootWork,
    ...bindAcpRootWork(rootWork, {
      prompt: () => Effect.succeed({ stopReason: "end_turn" as const }),
      cancel: base.cancel,
    }),
    subagents: routing.subagents,
  };
  const scope = Effect.runSync(Scope.make());
  const events: Array<ProviderRuntimeEvent> = [];
  const deps = {
    provider: "devin" as const,
    nativeEventLogger: undefined,
    quiet: "40 millis" as const,
    nowIso: Effect.succeed(NOW),
    makeEventStamp: () =>
      Effect.succeed({ eventId: EventId.make(crypto.randomUUID()), createdAt: NOW }),
    offerRuntimeEvent: (event: ProviderRuntimeEvent) => Effect.sync(() => void events.push(event)),
  };
  const ctx: DevinSessionContext = {
    threadId: THREAD_ID,
    sessionEpoch: 1,
    session: {
      provider: "devin",
      status: "ready",
      runtimeMode: "approval-required",
      threadId: THREAD_ID,
      sessionEpoch: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
    autoApprove: false,
    scope,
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
  Effect.runSync(forkNotificationFiber(deps, ctx, scope));
  // A prompt has returned: root output from here on is the agent's own.
  routing.notePromptReturned();
  const send = (params: EffectAcpSchema.SessionNotification) =>
    Effect.runPromise(routing.handleSessionUpdate(params));
  const sendSubagent = (...args: Parameters<typeof routing.handleSubagentUpdate>) =>
    Effect.runPromise(routing.handleSubagentUpdate(...args));
  const types = () => events.map((event) => event.type);
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return { acp, ctx, deps, events, routing, send, sendSubagent, types, close };
}
