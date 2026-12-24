/**
 * Grok Build 2.x subagents (subagents plan Phase 7). Grok does not send ACP v1
 * `subagent_update`; lifecycle frames arrive as `_x.ai/session_notification`, child activity as
 * ordinary `session/update`s on the child's session, and cancel and listing are `_x.ai` methods.
 * Shapes captured live against 2.0.25
 * (docs/validation/2026-12-23-grok-build-subagents-capture.md). Decoding is lenient: unknown
 * kinds and malformed frames are ignored, and an unknown status is never success.
 *
 * @module GrokBuildAcpExtension.subagents
 */
import { Effect } from "effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import type { AcpVendorSubagentDialect } from "./AcpSessionRuntime.subagents.ts";
import type { AcpSubagentSnapshot, AcpVendorSubagentPatch } from "./AcpSubagents.ts";

export const GROK_SESSION_NOTIFICATION_METHOD = "_x.ai/session_notification";
export const GROK_SUBAGENT_CANCEL_METHOD = "_x.ai/subagent/cancel";
export const GROK_SUBAGENT_LIST_RUNNING_METHOD = "_x.ai/subagent/list_running";
export const GROK_SUBAGENT_REQUEST_TIMEOUT = "5 seconds";

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Only the given fields, without the undefined ones. */
function defined<T extends object>(value: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function spawnedPatch(update: Fields, meta: Fields | undefined): AcpVendorSubagentPatch {
  return {
    state: { state: "running" },
    cancellable: true,
    ...defined<Pick<AcpVendorSubagentPatch, "title" | "model" | "subagentType">>({
      title: text(update.description),
      model: text(meta?.["x.ai/subagentModelName"]) ?? text(update.model),
      subagentType: text(update.subagent_type),
    }),
  };
}

export function grokFinishedPatch(update: Fields): AcpVendorSubagentPatch {
  const status = text(update.status);
  const error = text(update.error);
  const output = text(update.output);
  const metrics = defined<NonNullable<AcpVendorSubagentPatch["metrics"]>>({
    toolUses: count(update.tool_calls),
    durationMs: count(update.duration_ms),
  });
  const state =
    status === "completed"
      ? { state: "idle", stopReason: "end_turn" }
      : status === "cancelled"
        ? { state: "idle", stopReason: "cancelled", ...(error ? { errorMessage: error } : {}) }
        : {
            state: "idle",
            stopReason: "error",
            errorMessage: error ?? `Grok reported status "${status ?? "none"}".`,
          };
  return {
    state,
    ...(status === "completed" && output ? { text: output } : {}),
    ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
  };
}

/** An unknown or missing stop reason is a failed turn, never a completed one. */
function grokTurnState(stopReason: string | undefined) {
  if (stopReason === "end_turn") return "completed" as const;
  return stopReason === "cancelled" ? ("interrupted" as const) : ("failed" as const);
}

/** Applies one `_x.ai/session_notification` of the root session or a known child. */
export const applyGrokSessionNotification = Effect.fn("applyGrokSessionNotification")(function* (
  acp: Pick<AcpSessionRuntimeShape, "subagents">,
  params: unknown,
) {
  const runtime = acp.subagents;
  const frame = fields(params);
  const update = fields(frame?.update);
  const sessionId = text(frame?.sessionId);
  if (!runtime?.enabled || !update || !sessionId) return;
  const owner = yield* runtime.route(sessionId);
  if (owner._tag === "Unknown") return;
  const childSessionId = text(update.child_session_id) ?? text(update.subagent_id);
  switch (update.sessionUpdate) {
    case "subagent_spawned":
      if (!childSessionId) return;
      yield* runtime.applyVendorSubagent({
        childSessionId,
        parentSessionId: text(update.parent_session_id) ?? sessionId,
        patch: spawnedPatch(update, fields(frame?._meta)),
        rawPayload: params,
      });
      return;
    case "subagent_finished":
      if (!childSessionId) return;
      yield* runtime.applyVendorSubagent({
        childSessionId,
        patch: grokFinishedPatch(update),
        rawPayload: params,
      });
      return;
    case "turn_completed":
      if (owner._tag === "Root")
        yield* runtime.noteAgentTurnCompleted({
          promptId: text(update.prompt_id),
          state: grokTurnState(text(update.stop_reason)),
        });
      return;
    default:
      return;
  }
});

/**
 * A spawn tool call that completes while its child still runs was a background spawn (the
 * captured `rawInput` says `run_in_background: false` even for these). Matched by the
 * description, so only when exactly one running child has it; a child still running when the
 * root prompt returns is marked there too.
 */
export function readGrokBackgroundSubagent(
  params: EffectAcpSchema.SessionNotification,
  live: ReadonlyArray<AcpSubagentSnapshot>,
) {
  const update = params.update;
  if (update.sessionUpdate !== "tool_call_update" || update.status !== "completed") return;
  const input = fields(update.rawInput);
  // The completed spawn call's input has no `variant`; `run_in_background` identifies it.
  const description =
    typeof input?.run_in_background === "boolean" ? text(input.description) : undefined;
  const matches = description ? live.filter((child) => child.title === description) : [];
  return matches.length === 1
    ? { childSessionId: matches[0]!.sessionId, patch: { background: true } }
    : undefined;
}

const transportError = (detail: string) =>
  new EffectAcpErrors.AcpTransportError({ detail, cause: new Error(detail) });

/** Grok wraps extension replies in a second `result`. */
const replyBody = (response: unknown) => fields(fields(response)?.result) ?? fields(response);

const bounded = <A>(method: string, request: Effect.Effect<A, EffectAcpErrors.AcpError>) =>
  request.pipe(
    Effect.timeoutOrElse({
      duration: GROK_SUBAGENT_REQUEST_TIMEOUT,
      orElse: () => Effect.fail(transportError(`${method} timed out`)),
    }),
  );

export const grokSubagentDialect: AcpVendorSubagentDialect = {
  readRootUpdate: readGrokBackgroundSubagent,
  cancel: ({ request, rootSessionId, childSessionId }) =>
    bounded(
      GROK_SUBAGENT_CANCEL_METHOD,
      request(GROK_SUBAGENT_CANCEL_METHOD, {
        sessionId: rootSessionId,
        subagentId: childSessionId,
      }),
    ).pipe(
      Effect.flatMap((response) => {
        const body = replyBody(response);
        if (body?.cancelled === true) return Effect.succeed("requested" as const);
        const kind = text(fields(body?.outcome)?.kind);
        return kind === "not_found" || kind === "already_exited"
          ? Effect.succeed("gone" as const)
          : Effect.fail(
              transportError(`Grok did not cancel the subagent (${kind ?? "no reason"})`),
            );
      }),
    ),
};

/** Registers children still running on a reopened session. Failure is logged and ignored. */
export const restoreGrokRunningSubagents = Effect.fn("restoreGrokRunningSubagents")(function* (
  acp: Pick<AcpSessionRuntimeShape, "subagents" | "request">,
  sessionId: string,
) {
  const runtime = acp.subagents;
  if (!runtime?.enabled) return;
  yield* bounded(
    GROK_SUBAGENT_LIST_RUNNING_METHOD,
    acp.request(GROK_SUBAGENT_LIST_RUNNING_METHOD, { sessionId }),
  ).pipe(
    Effect.flatMap((response) => {
      const listed = replyBody(response)?.subagents;
      return Effect.forEach(
        Array.isArray(listed) ? listed : [],
        (entry: unknown) => {
          const child = fields(entry);
          const childSessionId = text(child?.childSessionId) ?? text(child?.subagentId);
          if (!child || !childSessionId) return Effect.void;
          return runtime.applyVendorSubagent({
            childSessionId,
            parentSessionId: text(child.parentSessionId) ?? sessionId,
            patch: spawnedPatch(
              { description: child.description, subagent_type: child.subagentType },
              undefined,
            ),
            rawPayload: entry,
          });
        },
        { discard: true },
      ).pipe(Effect.andThen(runtime.noteRestoredChildren));
    }),
    Effect.catch((error) =>
      Effect.logWarning("Could not list running Grok subagents", {
        sessionId,
        error: error.message,
      }),
    ),
  );
});
