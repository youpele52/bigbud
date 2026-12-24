/**
 * ACP v1 subagent additions (stabilised in ACP v1.20.0), hand-written because the generated
 * schema in `_generated/` is v0.11.3 and has no generator. `schema.ts` does not re-export
 * this module; import it from `effect-acp/subagents`.
 *
 * - The client opts in with `clientCapabilities.subagents: {}`.
 * - The agent announces and updates a child with `sessionUpdate: "subagent_update"` on the
 *   parent session. Omitted fields keep their previous value and `null` clears them.
 * - The child's own updates arrive as ordinary `session/update`s under its own session ID.
 * - `session/cancel` on the child is allowed only when `capabilities.cancel` is an object.
 *
 * See https://agentclientprotocol.com/protocol/v1/subagents.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Meta = Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)));

export const SUBAGENT_UPDATE_KIND = "subagent_update" as const;

/** Work states defined by ACP v1. Agents may send others; they are kept as plain strings. */
export const SUBAGENT_STATES = ["running", "idle", "requires_action", "unknown"] as const;
export type KnownSubagentState = (typeof SUBAGENT_STATES)[number];

/** `clientCapabilities.subagents`: `{}` advertises support; omitted or `null` does not. */
export const SubagentCapabilities = Schema.Struct({ _meta: Meta });
export type SubagentCapabilities = typeof SubagentCapabilities.Type;

/** Client capability keys added by ACP subagents, for widening an `initialize` payload. */
export const SubagentClientCapabilities = Schema.Struct({
  subagents: Schema.optionalKey(Schema.NullOr(SubagentCapabilities)),
});
export type SubagentClientCapabilities = typeof SubagentClientCapabilities.Type;

/** Per-child mutations the client may perform. An object `cancel` (even `{}`) allows it. */
export const SubagentSessionCapabilities = Schema.Struct({
  cancel: Schema.optionalKey(Schema.NullOr(Schema.Struct({ _meta: Meta }))),
  _meta: Meta,
});
export type SubagentSessionCapabilities = typeof SubagentSessionCapabilities.Type;

/** Why a child's run failed; sent with `idle` and `stopReason: "error"`. */
export const SubagentError = Schema.Struct({
  code: Schema.Number,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
  _meta: Meta,
});
export type SubagentError = typeof SubagentError.Type;

/**
 * `state.error` is diagnostic only, so a malformed one never fails the update: its string
 * `message` is kept, otherwise the error is dropped.
 */
const LenientSubagentError = Schema.optionalKey(
  Schema.NullOr(Schema.Union([SubagentError, Schema.Struct({ message: Schema.String })])),
).pipe(Schema.catchDecoding(() => Effect.succeedNone));

/**
 * A concrete work-state snapshot; it replaces the previous one whole. `stopReason` applies to
 * `idle` (for example `end_turn`, `cancelled` or `error`).
 */
export const SubagentStateUpdate = Schema.Struct({
  state: Schema.String,
  stopReason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: LenientSubagentError,
  _meta: Meta,
});
export type SubagentStateUpdate = typeof SubagentStateUpdate.Type;

/** The `update` of a `subagent_update`; `sessionId` is the child's session ID. */
export const SubagentUpdate = Schema.Struct({
  sessionUpdate: Schema.Literal(SUBAGENT_UPDATE_KIND),
  sessionId: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  capabilities: Schema.optionalKey(Schema.NullOr(SubagentSessionCapabilities)),
  state: Schema.optionalKey(Schema.NullOr(SubagentStateUpdate)),
  cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  additionalDirectories: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  _meta: Meta,
});
export type SubagentUpdate = typeof SubagentUpdate.Type;

/** `session/update` params carrying a `subagent_update`; `sessionId` is the parent's. */
export const SubagentUpdateNotification = Schema.Struct({
  sessionId: Schema.String,
  update: SubagentUpdate,
  _meta: Meta,
});
export type SubagentUpdateNotification = typeof SubagentUpdateNotification.Type;

export function isKnownSubagentState(state: string): state is KnownSubagentState {
  return (SUBAGENT_STATES as ReadonlyArray<string>).includes(state);
}

/** Whether the client may send `session/cancel` for this child, per its latest capabilities. */
export function canCancelSubagent(capabilities: SubagentSessionCapabilities | null | undefined) {
  return capabilities?.cancel != null;
}
