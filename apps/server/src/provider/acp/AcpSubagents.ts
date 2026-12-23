/**
 * Known ACP subagent (child session) state for one ACP runtime.
 *
 * ACP v1 announces a child with `subagent_update` on its parent session; the child's own
 * activity then arrives as ordinary `session/update`s under the child's session ID. This module
 * learns children only from a `subagent_update` sent on the root session or on a known child
 * (nesting), keeps each child's tool-call and text state apart from the root's, and folds child
 * activity into a bounded snapshot. It never produces parent output: the runtime maps snapshots
 * to `providerSubagentEvent` (`AcpSubagents.events.ts`).
 *
 * - Omitted fields keep their value, `null` clears it, and `capabilities`/`state` replace whole.
 * - The first update fixes a child's parent; later updates cannot move it or create a cycle.
 * - At most `ACP_SUBAGENTS_MAX` children are kept. When full, the oldest idle leaf is forgotten;
 *   with none, the new child is refused (its updates are then dropped as unknown).
 *
 * See https://agentclientprotocol.com/protocol/v1/subagents. Vendors that announce children
 * with their own frames (Grok Build) enter through `applyVendorSubagent`, which shares the
 * same admission and state rules.
 *
 * @module AcpSubagents
 */
import {
  appendSubagentStep,
  completeSubagentStep,
  type ProviderSubagentStep,
} from "@bigbud/shared/providerSubagents";
import type * as EffectAcpSchema from "effect-acp/schema";
import { canCancelSubagent, type SubagentUpdate } from "effect-acp/subagents";

import { mergeToolCallState, parseSessionUpdateEvent } from "./AcpRuntimeModel.ts";
import type { AcpToolCallState } from "./AcpRuntimeModel.toolCalls.ts";

/** Most children (all depths) one runtime tracks, matching the OpenCode V2 family limit. */
export const ACP_SUBAGENTS_MAX = 32;
/** Open tool calls kept per child; older ones are forgotten first. */
const CHILD_TOOL_CALLS_MAX = 64;
/** Tail of the child's current reply kept for progress and result summaries. */
const CHILD_TEXT_MAX = 2_000;

/** Facts only some vendors report; absent ones are never set. */
export interface AcpSubagentVendorFacts {
  readonly subagentType?: string;
  readonly model?: string;
  readonly prompt?: string;
  readonly background?: boolean;
  readonly metrics?: { readonly toolUses?: number; readonly durationMs?: number };
}

/** A vendor frame's change to one child; omitted fields keep their value. */
export interface AcpVendorSubagentPatch extends AcpSubagentVendorFacts {
  readonly title?: string;
  readonly cancellable?: boolean;
  /** Replaces the previous state whole, like a `subagent_update` state. */
  readonly state?: {
    readonly state: string;
    readonly stopReason?: string;
    readonly errorMessage?: string;
  };
  /** The child's final reply. */
  readonly text?: string;
}

export interface AcpSubagentSnapshot extends AcpSubagentVendorFacts {
  /** The child's session ID (its native ID). */
  readonly sessionId: string;
  /** The root session or another known child. */
  readonly parentSessionId: string;
  /** 1 for a child of the root session. */
  readonly depth: number;
  readonly title?: string;
  readonly description?: string;
  /** ACP work state as reported (`running`, `idle`, `requires_action`, `unknown` or newer). */
  readonly state?: string;
  readonly stopReason?: string;
  /** The message of the state's `error`, when the run failed with one. */
  readonly errorMessage?: string;
  /** Whether `session/cancel` may target this child (`capabilities.cancel` is an object). */
  readonly cancellable: boolean;
  readonly lastToolName?: string;
  readonly recentSteps?: ReadonlyArray<ProviderSubagentStep>;
  /** Tail of the text the child wrote in its current run. */
  readonly text?: string;
  /** Monotonic per runtime; orders snapshots of every child. */
  readonly revision: number;
}

export type AcpSessionRoute =
  | { readonly _tag: "Root" }
  | { readonly _tag: "Child"; readonly subagent: AcpSubagentSnapshot }
  | { readonly _tag: "Unknown" };

export type AcpSubagentUpdateResult =
  | { readonly _tag: "Accepted"; readonly subagent: AcpSubagentSnapshot }
  | { readonly _tag: "Rejected"; readonly reason: string };

interface ChildRecord {
  snapshot: AcpSubagentSnapshot;
  readonly toolCalls: Map<string, AcpToolCallState>;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function patchText(
  target: Mutable<AcpSubagentSnapshot>,
  key: "title" | "description",
  value: string | null | undefined,
) {
  if (value === undefined) return;
  const trimmed = value?.trim();
  if (trimmed) target[key] = trimmed;
  else delete target[key];
}

function isIdle(snapshot: AcpSubagentSnapshot) {
  return snapshot.state === "idle";
}

/** The state replaces the previous one whole, including its error. */
function replaceState(
  next: Mutable<AcpSubagentSnapshot>,
  state: {
    readonly state: string;
    readonly stopReason?: string | null | undefined;
    readonly errorMessage?: string | undefined;
  } | null,
) {
  const wasIdle = isIdle(next);
  delete next.errorMessage;
  delete next.stopReason;
  if (state === null) delete next.state;
  else {
    next.state = state.state;
    if (state.stopReason) next.stopReason = state.stopReason;
    const errorMessage = state.errorMessage?.trim();
    if (errorMessage) next.errorMessage = errorMessage;
  }
  // New work after idle: the previous run's reply is no longer current.
  if (wasIdle && next.state !== "idle") delete next.text;
}

/** The prompt a delegating agent echoes on the child's session (`_meta.taskCallId`). */
function readDelegatedPrompt(update: EffectAcpSchema.SessionNotification["update"]) {
  if (update.sessionUpdate !== "user_message_chunk" || update.content.type !== "text") return;
  const meta: unknown = update._meta;
  if (typeof meta !== "object" || meta === null || !("taskCallId" in meta)) return;
  return update.content.text;
}

export interface AcpSubagentRegistry {
  /** Where a session ID belongs once the root is known. */
  readonly route: (sessionId: string, rootSessionId: string) => AcpSessionRoute;
  /** Applies a `subagent_update` sent on `parentSessionId`. */
  readonly applySubagentUpdate: (
    parentSessionId: string,
    rootSessionId: string,
    update: SubagentUpdate,
  ) => AcpSubagentUpdateResult;
  /**
   * Applies a vendor's own lifecycle frame. With `parentSessionId` the child is announced (and
   * created when new); without it only a known child changes.
   */
  readonly applyVendorSubagent: (input: {
    readonly childSessionId: string;
    readonly parentSessionId?: string;
    readonly rootSessionId: string;
    readonly patch: AcpVendorSubagentPatch;
  }) => AcpSubagentUpdateResult;
  /**
   * Folds a known child's own `session/update` into its state. Returns the new snapshot when
   * something shown changed (a tool started or ended); text alone is kept for the next one.
   */
  readonly applyChildUpdate: (
    params: EffectAcpSchema.SessionNotification,
    observedAt: string,
  ) => AcpSubagentSnapshot | undefined;
  /** Children that are not idle, oldest first. */
  readonly live: () => ReadonlyArray<AcpSubagentSnapshot>;
  readonly get: (sessionId: string) => AcpSubagentSnapshot | undefined;
}

export function makeAcpSubagentRegistry(): AcpSubagentRegistry {
  const children = new Map<string, ChildRecord>();
  let revision = 0;
  const nextRevision = () => (revision += 1);

  const evictOneIdleLeaf = () => {
    const parents = new Set([...children.values()].map((c) => c.snapshot.parentSessionId));
    for (const [sessionId, child] of children) {
      if (isIdle(child.snapshot) && !parents.has(sessionId)) {
        children.delete(sessionId);
        return true;
      }
    }
    return false;
  };

  /** Admits `childSessionId` under `parentSessionId`, creating its record when new. */
  const admit = (
    parentSessionId: string,
    rootSessionId: string,
    childSessionId: string,
  ): ChildRecord | string => {
    const sessionId = childSessionId.trim();
    if (!sessionId || sessionId === rootSessionId || sessionId === parentSessionId)
      return "invalid child session ID";
    const parent = parentSessionId === rootSessionId ? undefined : children.get(parentSessionId);
    if (parentSessionId !== rootSessionId && !parent) return "unknown parent session";
    const existing = children.get(sessionId);
    if (existing && existing.snapshot.parentSessionId !== parentSessionId)
      return "a child cannot move to another parent";
    if (!existing && children.size >= ACP_SUBAGENTS_MAX && !evictOneIdleLeaf())
      return `more than ${ACP_SUBAGENTS_MAX} subagents`;
    return (
      existing ?? {
        snapshot: {
          sessionId,
          parentSessionId,
          depth: (parent?.snapshot.depth ?? 0) + 1,
          cancellable: false,
          revision: 0,
        },
        toolCalls: new Map(),
      }
    );
  };

  const commit = (
    record: ChildRecord,
    next: Mutable<AcpSubagentSnapshot>,
  ): AcpSubagentUpdateResult => {
    next.revision = nextRevision();
    record.snapshot = next;
    children.set(next.sessionId, record);
    return { _tag: "Accepted", subagent: next };
  };

  const applySubagentUpdate: AcpSubagentRegistry["applySubagentUpdate"] = (
    parentSessionId,
    rootSessionId,
    update,
  ) => {
    const record = admit(parentSessionId, rootSessionId, update.sessionId);
    if (typeof record === "string") return { _tag: "Rejected", reason: record };
    const next: Mutable<AcpSubagentSnapshot> = { ...record.snapshot };
    patchText(next, "title", update.title);
    patchText(next, "description", update.description);
    if (update.capabilities !== undefined)
      next.cancellable = canCancelSubagent(update.capabilities);
    if (update.state !== undefined)
      replaceState(
        next,
        update.state && {
          state: update.state.state,
          stopReason: update.state.stopReason,
          errorMessage: update.state.error?.message,
        },
      );
    return commit(record, next);
  };

  const applyVendorSubagent: AcpSubagentRegistry["applyVendorSubagent"] = (input) => {
    const record =
      input.parentSessionId === undefined
        ? (children.get(input.childSessionId) ?? "unknown child session")
        : admit(input.parentSessionId, input.rootSessionId, input.childSessionId);
    if (typeof record === "string") return { _tag: "Rejected", reason: record };
    const { state, ...facts } = input.patch;
    const next: Mutable<AcpSubagentSnapshot> = { ...record.snapshot };
    if (state) replaceState(next, state);
    Object.assign(next, facts);
    return commit(record, next);
  };

  const applyChildUpdate: AcpSubagentRegistry["applyChildUpdate"] = (params, observedAt) => {
    const record = children.get(params.sessionId);
    if (!record) return undefined;
    let changed = false;
    const next: Mutable<AcpSubagentSnapshot> = { ...record.snapshot };
    const prompt = readDelegatedPrompt(params.update);
    if (prompt) {
      next.prompt = `${next.prompt ?? ""}${prompt}`.slice(0, CHILD_TEXT_MAX);
      changed = true;
    }
    for (const event of parseSessionUpdateEvent(params).events) {
      if (event._tag === "ContentDelta") {
        next.text = `${next.text ?? ""}${event.text}`.slice(-CHILD_TEXT_MAX);
        continue;
      }
      if (event._tag !== "ToolCallUpdated") continue;
      const id = event.toolCall.toolCallId;
      const previous = record.toolCalls.get(id);
      const merged = mergeToolCallState(previous, event.toolCall);
      const toolName = merged.title ?? merged.kind ?? "tool";
      const label = merged.command ?? merged.detail;
      if (merged.status === "completed" || merged.status === "failed") {
        record.toolCalls.delete(id);
        next.recentSteps = next.recentSteps?.some((step) => step.id === id)
          ? completeSubagentStep(next.recentSteps, id, merged.status)
          : appendSubagentStep(next.recentSteps, {
              id,
              toolName,
              label,
              status: merged.status,
              at: observedAt,
            });
        next.lastToolName = toolName;
        changed = true;
        continue;
      }
      record.toolCalls.set(id, merged);
      if (record.toolCalls.size > CHILD_TOOL_CALLS_MAX) {
        const oldest = record.toolCalls.keys().next().value;
        if (oldest !== undefined) record.toolCalls.delete(oldest);
      }
      if (previous === undefined || previous.title !== merged.title) {
        next.recentSteps = appendSubagentStep(next.recentSteps, {
          id,
          toolName,
          label,
          status: "running",
          at: observedAt,
        });
        next.lastToolName = toolName;
        changed = true;
      }
    }
    if (!changed) {
      record.snapshot = next;
      return undefined;
    }
    next.revision = nextRevision();
    record.snapshot = next;
    return next;
  };

  return {
    route: (sessionId, rootSessionId) => {
      if (sessionId === rootSessionId) return { _tag: "Root" };
      const child = children.get(sessionId);
      return child ? { _tag: "Child", subagent: child.snapshot } : { _tag: "Unknown" };
    },
    applySubagentUpdate,
    applyVendorSubagent,
    applyChildUpdate,
    live: () => [...children.values()].map((c) => c.snapshot).filter((s) => !isIdle(s)),
    get: (sessionId) => children.get(sessionId)?.snapshot,
  };
}
