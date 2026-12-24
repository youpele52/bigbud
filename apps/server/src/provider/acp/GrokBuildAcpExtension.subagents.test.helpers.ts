/**
 * Replays trimmed frames of the live Grok Build captures
 * (docs/validation/2026-12-23-grok-build-subagents-capture.md) through the real routing, root
 * update handler and Grok decoder.
 */
import { readFileSync } from "node:fs";

import { Effect, Queue, Ref, Schema, Stream } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import * as EffectAcpSchema from "effect-acp/schema";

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
import {
  applyGrokSessionNotification,
  grokSubagentDialect,
} from "./GrokBuildAcpExtension.subagents.ts";

export interface GrokFrame {
  readonly method?: string;
  readonly params?: any;
  readonly result?: any;
}

export function grokFrames(name: "foreground" | "background" | "cancel"): ReadonlyArray<GrokFrame> {
  const url = new URL(`./GrokBuildSubagents.fixtures/${name}.jsonl`, import.meta.url);
  return readFileSync(url, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as GrokFrame);
}

export const rootSessionOf = (frames: ReadonlyArray<GrokFrame>): string =>
  frames.find((frame) => frame.params?.update?.sessionUpdate === "subagent_spawned")!.params
    .sessionId;

const decodeUpdate = Schema.decodeUnknownSync(EffectAcpSchema.SessionNotification);

const isReplyEffect = (value: unknown): value is Effect.Effect<never> => Effect.isEffect(value);

export function makeGrokHarness(
  root: string,
  options: {
    readonly enabled?: boolean;
    /** Reply to an extension request; a failure stands for a transport or agent error. */
    readonly reply?: (method: string, payload: any) => unknown;
  } = {},
) {
  const enabled = options.enabled ?? true;
  const queue = Effect.runSync(Queue.unbounded<AcpParsedSessionEvent>());
  const modeStateRef = Effect.runSync(Ref.make<AcpSessionModeState | undefined>(undefined));
  const toolCallsRef = Effect.runSync(Ref.make(new Map<string, AcpToolCallState>()));
  const assistantSegmentRef = Effect.runSync(
    Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 }),
  );
  const requests: Array<{ method: string; payload: unknown }> = [];
  const request = (method: string, payload: unknown) =>
    Effect.suspend(() => {
      requests.push({ method, payload });
      const reply = options.reply?.(method, payload);
      // An effect stands for a reply that is slow or never comes.
      if (isReplyEffect(reply)) return reply;
      return reply instanceof Error
        ? Effect.fail(
            new EffectAcpErrors.AcpTransportError({ detail: reply.message, cause: reply }),
          )
        : Effect.succeed(reply);
    });
  const routing = makeAcpRuntimeSubagentRouting({
    enabled,
    queue,
    rootSessionId: Effect.succeed(root),
    handleRoot: (params) =>
      handleSessionUpdate({ queue, modeStateRef, toolCallsRef, assistantSegmentRef, params }),
    cancelSession: () => Effect.die("Grok children are not cancelled with session/cancel"),
    cancelChild: (childSessionId) =>
      grokSubagentDialect.cancel({ request, rootSessionId: root, childSessionId }),
    readRootUpdate: grokSubagentDialect.readRootUpdate,
  });
  const acp: AcpSessionRuntimeShape = {
    ...createFakeAcpSessionRuntime(),
    getEvents: () => Stream.fromQueue(queue),
    request,
    subagents: routing.subagents,
  };
  const feed = async (frame: GrokFrame) => {
    if (frame.method === "session/update")
      await Effect.runPromise(routing.handleSessionUpdate(decodeUpdate(frame.params)));
    else if (frame.method === "_x.ai/session_notification")
      await Effect.runPromise(applyGrokSessionNotification(acp, frame.params));
  };
  const takeQueued = () => Effect.runSync(Queue.clear(queue));
  return { acp, routing, queue, requests, feed, takeQueued };
}
