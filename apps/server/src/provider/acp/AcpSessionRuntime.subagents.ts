/**
 * Session filter and subagent routing for one ACP runtime (plan Phase 4, steps 2, 3, 5 and 7).
 *
 * Active only when the client advertised `clientCapabilities.subagents`; otherwise every update
 * goes to the root handler exactly as before, so agents that never opted in (Cursor) are
 * unchanged. When active:
 *
 * - Updates before the root session ID is known, and updates for the root, go to the root
 *   handler as today.
 * - Updates for a known child fold into that child's state (`AcpSubagents.ts`) and surface as
 *   `SubagentUpdated`, never as parent output.
 * - Updates for any other session are dropped with a debug log.
 * - Root output after the last prompt returned is preceded by `OutOfTurnActivity`, so the
 *   adapter can open a provider-initiated turn for it.
 *
 * A vendor with its own subagent frames supplies an `AcpVendorSubagentDialect` and reports
 * them through `applyVendorSubagent` and `noteAgentTurnCompleted`.
 *
 * @module AcpSessionRuntime.subagents
 */
import { Effect, Queue } from "effect";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import type { SubagentUpdateNotification } from "effect-acp/subagents";

import type { AcpParsedSessionEvent } from "./AcpRuntimeModel.ts";
import { makeAcpSubagentCancel } from "./AcpSessionRuntime.subagents.cancel.ts";
import {
  makeAcpSubagentRegistry,
  type AcpSessionRoute,
  type AcpSubagentSnapshot,
  type AcpVendorSubagentPatch,
} from "./AcpSubagents.ts";

/** `gone`: the agent no longer runs the child and will report nothing further. */
export type AcpSubagentCancelOutcome = "requested" | "gone";

/** How a vendor outside ACP v1 subagents cancels and describes its children. */
export interface AcpVendorSubagentDialect {
  /** Replaces `session/cancel` for a child; fails when the cancel is unconfirmed. */
  readonly cancel: (input: {
    readonly request: (
      method: string,
      payload: unknown,
    ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
    readonly rootSessionId: string;
    readonly childSessionId: string;
  }) => Effect.Effect<AcpSubagentCancelOutcome, EffectAcpErrors.AcpError>;
  /** A child fact only visible in the root session's own updates. */
  readonly readRootUpdate?: (
    params: EffectAcpSchema.SessionNotification,
    live: ReadonlyArray<AcpSubagentSnapshot>,
  ) => { readonly childSessionId: string; readonly patch: AcpVendorSubagentPatch } | undefined;
}

/** How a turn the agent ran on its own ended. */
export type AcpAgentTurnState = "completed" | "interrupted" | "failed";

/** The queued `AgentTurnCompleted` event, with the outcome the agent reported. */
export type AcpAgentTurnCompletedEvent = Extract<
  AcpParsedSessionEvent,
  { readonly _tag: "AgentTurnCompleted" }
> & { readonly state?: AcpAgentTurnState };

export interface AcpSubagentCancelResult {
  /** Children sent `session/cancel`; each confirms by reporting `idle` with `cancelled`. */
  readonly cancelled: ReadonlyArray<AcpSubagentSnapshot>;
  /** Live children that could not be cancelled (no `cancel` capability, or the send failed). */
  readonly unconfirmed: ReadonlyArray<AcpSubagentSnapshot>;
}

/** The subagent facet of an ACP runtime; absent on runtimes built without it (test fakes). */
export interface AcpRuntimeSubagents {
  /** True when the client advertised `clientCapabilities.subagents`. */
  readonly enabled: boolean;
  /** Owner of a request's `sessionId`; always `Root` when disabled, unset or not yet known. */
  readonly route: (sessionId: string | undefined) => Effect.Effect<AcpSessionRoute>;
  /** True after a prompt returned and before the next one: root work is the agent's own. */
  readonly isOutOfTurn: () => boolean;
  /** Applies a vendor lifecycle frame and surfaces it as `SubagentUpdated`. */
  readonly applyVendorSubagent: (input: {
    readonly childSessionId: string;
    readonly parentSessionId?: string;
    readonly patch: AcpVendorSubagentPatch;
    readonly rawPayload: unknown;
  }) => Effect.Effect<void>;
  /**
   * The agent ended a turn; queued in order only when no prompt is waiting on it, and never for
   * the turn of the user's own prompt.
   */
  readonly noteAgentTurnCompleted: (turn: {
    readonly promptId?: string | undefined;
    readonly state: AcpAgentTurnState;
  }) => Effect.Effect<void>;
  /**
   * A reopened session still runs children: root work before the first prompt is the agent's
   * own. Not for history replay.
   */
  readonly noteRestoredChildren: Effect.Effect<void>;
  /** Session IDs of the children that are not idle. */
  readonly liveSessionIds: Effect.Effect<ReadonlyArray<string>>;
  /** Cancels live cancellable children (only `sessionIds` when given), deepest first. */
  readonly cancelLive: (
    sessionIds?: ReadonlyArray<string>,
  ) => Effect.Effect<AcpSubagentCancelResult>;
}

type PromptPhase = "none" | "inFlight" | "returned";

/** Grok's prompt ID prefix for a reply it woke itself for. */
const AGENT_PROMPT_ID_PREFIX = "subagent-completed-";
const ROOT_ROUTE: AcpSessionRoute = { _tag: "Root" };

/** Root updates that are the agent's own output (not mode, usage or command lists). */
function isRootOutput(params: EffectAcpSchema.SessionNotification) {
  const update = params.update;
  switch (update.sessionUpdate) {
    case "tool_call":
    case "tool_call_update":
    case "plan":
      return true;
    case "agent_message_chunk":
      return update.content.type === "text" && update.content.text.length > 0;
    default:
      return false;
  }
}

export function makeAcpRuntimeSubagentRouting(input: {
  readonly enabled: boolean;
  readonly queue: Queue.Queue<AcpParsedSessionEvent>;
  readonly rootSessionId: Effect.Effect<string | undefined>;
  readonly handleRoot: (params: EffectAcpSchema.SessionNotification) => Effect.Effect<void>;
  readonly cancelSession: (sessionId: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  /** Vendor child cancel; `cancelSession` is used when absent. */
  readonly cancelChild?: (
    sessionId: string,
  ) => Effect.Effect<AcpSubagentCancelOutcome, EffectAcpErrors.AcpError>;
  readonly readRootUpdate?: AcpVendorSubagentDialect["readRootUpdate"];
}) {
  const registry = makeAcpSubagentRegistry();
  let promptPhase: PromptPhase = "none";
  /** Prompt IDs the agent gave the current user prompt. */
  const userPromptIds = new Set<string>();

  const applyVendorSubagent: AcpRuntimeSubagents["applyVendorSubagent"] = (change) =>
    Effect.gen(function* () {
      const root = input.enabled ? yield* input.rootSessionId : undefined;
      if (root === undefined) return;
      const result = registry.applyVendorSubagent({ ...change, rootSessionId: root });
      if (result._tag === "Rejected") {
        yield* Effect.logDebug("ACP vendor subagent frame rejected", {
          childSessionId: change.childSessionId,
          reason: result.reason,
        });
        return;
      }
      yield* Queue.offer(input.queue, {
        _tag: "SubagentUpdated",
        subagent: result.subagent,
        rawPayload: change.rawPayload,
      });
    });

  const handleSessionUpdate = (params: EffectAcpSchema.SessionNotification) =>
    Effect.gen(function* () {
      if (!input.enabled) return yield* input.handleRoot(params);
      const root = yield* input.rootSessionId;
      if (root === undefined || params.sessionId === root) {
        if (root !== undefined && promptPhase === "returned" && isRootOutput(params))
          yield* Queue.offer(input.queue, { _tag: "OutOfTurnActivity" });
        const promptId: unknown = params._meta?.promptId;
        // A reply the agent woke itself for is never the user's, even while a prompt runs.
        if (
          promptPhase === "inFlight" &&
          typeof promptId === "string" &&
          !promptId.startsWith(AGENT_PROMPT_ID_PREFIX)
        )
          userPromptIds.add(promptId);
        yield* input.handleRoot(params);
        const fact = input.readRootUpdate?.(params, registry.live());
        if (fact) yield* applyVendorSubagent({ ...fact, rawPayload: params });
        return;
      }
      if (registry.route(params.sessionId, root)._tag === "Child") {
        const subagent = registry.applyChildUpdate(params, new Date().toISOString());
        if (subagent)
          yield* Queue.offer(input.queue, {
            _tag: "SubagentUpdated",
            subagent,
            rawPayload: params,
          });
        return;
      }
      yield* Effect.logDebug("ACP session update for an unknown session; dropped", {
        sessionId: params.sessionId,
        sessionUpdate: params.update.sessionUpdate,
      });
    });

  const handleSubagentUpdate = (notification: SubagentUpdateNotification) =>
    Effect.gen(function* () {
      const root = input.enabled ? yield* input.rootSessionId : undefined;
      if (root === undefined) {
        yield* Effect.logDebug("ACP subagent_update before opt-in or session start; dropped", {
          sessionId: notification.sessionId,
          childSessionId: notification.update.sessionId,
        });
        return;
      }
      const result = registry.applySubagentUpdate(
        notification.sessionId,
        root,
        notification.update,
      );
      if (result._tag === "Rejected") {
        yield* Effect.logDebug("ACP subagent_update rejected", {
          sessionId: notification.sessionId,
          childSessionId: notification.update.sessionId,
          reason: result.reason,
        });
        return;
      }
      yield* Queue.offer(input.queue, {
        _tag: "SubagentUpdated",
        subagent: result.subagent,
        rawPayload: notification,
      });
    });

  const cancelLive = makeAcpSubagentCancel({
    registry,
    cancelSession: input.cancelSession,
    cancelChild: input.cancelChild,
    applyVendorSubagent,
  });

  /** A foreground child blocks its prompt, so one still running when it ends is background. */
  const markRunningAsBackground = () => {
    for (const child of registry.live()) {
      if (child.background) continue;
      const result = registry.applyVendorSubagent({
        childSessionId: child.sessionId,
        rootSessionId: child.parentSessionId,
        patch: { background: true },
      });
      if (result._tag === "Accepted")
        Queue.offerUnsafe(input.queue, {
          _tag: "SubagentUpdated",
          subagent: result.subagent,
          rawPayload: { subagentId: child.sessionId, background: true },
        });
    }
  };

  const subagents: AcpRuntimeSubagents = {
    enabled: input.enabled,
    route: (sessionId) =>
      !input.enabled || sessionId === undefined
        ? Effect.succeed(ROOT_ROUTE)
        : input.rootSessionId.pipe(
            Effect.map((root) =>
              root === undefined ? ROOT_ROUTE : registry.route(sessionId, root),
            ),
          ),
    isOutOfTurn: () => input.enabled && promptPhase === "returned",
    applyVendorSubagent,
    noteAgentTurnCompleted: ({ promptId, state }) =>
      Effect.suspend(() => {
        if (!input.enabled || promptPhase !== "returned") return Effect.void;
        if (promptId !== undefined && userPromptIds.has(promptId)) return Effect.void;
        const event: AcpAgentTurnCompletedEvent = { _tag: "AgentTurnCompleted", state };
        return Queue.offer(input.queue, event).pipe(Effect.asVoid);
      }),
    noteRestoredChildren: Effect.sync(() => {
      if (promptPhase === "none" && registry.live().length > 0) promptPhase = "returned";
    }),
    liveSessionIds: Effect.sync(() => registry.live().map((child) => child.sessionId)),
    cancelLive,
  };

  return {
    handleSessionUpdate,
    handleSubagentUpdate,
    subagents,
    notePromptStarted: () => {
      promptPhase = "inFlight";
      userPromptIds.clear();
    },
    /** `stopReason` is absent when the prompt failed or was interrupted. */
    notePromptReturned: (stopReason?: string) => {
      promptPhase = "returned";
      if (stopReason === "end_turn") markRunningAsBackground();
    },
  };
}
