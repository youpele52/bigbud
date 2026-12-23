/**
 * A fake ACP runtime whose session updates go through the real subagent routing and root
 * update handler, so adapter tests see exactly the parsed events a live runtime would queue.
 */
import { Effect, Queue, Ref, Stream } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import type { SubagentUpdateNotification } from "effect-acp/subagents";

import type {
  AcpParsedSessionEvent,
  AcpSessionModeState,
  AcpToolCallState,
} from "./AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import {
  handleSessionUpdate,
  type AcpAssistantSegmentState,
} from "./AcpSessionRuntime.sessionUpdate.ts";
import { makeAcpRuntimeSubagentRouting } from "./AcpSessionRuntime.subagents.ts";
import { createFakeAcpSessionRuntime } from "./AcpSessionRuntime.test.helpers.ts";
import { PARENT } from "./AcpSubagents.test.helpers.ts";

export function makeSubagentRuntimeHarness(options: { readonly enabled?: boolean } = {}) {
  const queue = Effect.runSync(Queue.unbounded<AcpParsedSessionEvent>());
  const modeStateRef = Effect.runSync(Ref.make<AcpSessionModeState | undefined>(undefined));
  const toolCallsRef = Effect.runSync(Ref.make(new Map<string, AcpToolCallState>()));
  const assistantSegmentRef = Effect.runSync(
    Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 }),
  );
  /** `session/cancel` targets in order; the root is recorded as `root`. */
  const cancels: Array<string> = [];
  const routing = makeAcpRuntimeSubagentRouting({
    enabled: options.enabled ?? true,
    queue,
    rootSessionId: Effect.succeed(PARENT),
    handleRoot: (params) =>
      handleSessionUpdate({ queue, modeStateRef, toolCallsRef, assistantSegmentRef, params }),
    cancelSession: (sessionId) => Effect.sync(() => void cancels.push(sessionId)),
  });
  const acp: AcpSessionRuntimeShape = {
    ...createFakeAcpSessionRuntime(),
    getEvents: () => Stream.fromQueue(queue),
    cancel: Effect.sync(() => void cancels.push("root")),
    subagents: routing.subagents,
  };
  const send = (params: EffectAcpSchema.SessionNotification) =>
    Effect.runPromise(routing.handleSessionUpdate(params));
  const sendSubagent = (notification: SubagentUpdateNotification) =>
    Effect.runPromise(routing.handleSubagentUpdate(notification));
  /** Parsed events queued so far, for tests that apply them without a notification fiber. */
  const takeQueued = () => Effect.runSync(Queue.clear(queue));
  return { acp, routing, cancels, send, sendSubagent, takeQueued };
}
