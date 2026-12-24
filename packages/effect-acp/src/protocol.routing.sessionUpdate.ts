import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as AcpSchema from "./_generated/schema.gen.ts";
import { CLIENT_METHODS } from "./_generated/meta.gen.ts";
import * as AcpError from "./errors.ts";
import { stripSessionContentFromUpdate } from "./protocol.routing.sessionContent.ts";
import type { AcpIncomingNotification } from "./protocol.ts";
import { SUBAGENT_UPDATE_KIND, SubagentUpdateNotification } from "./subagents.ts";

type KnownSessionUpdateKind = AcpSchema.SessionNotification["update"]["sessionUpdate"];

/** Every kind the generated v0.11.3 union decodes. A type error flags drift from the schema. */
const KNOWN_SESSION_UPDATE_KINDS: Readonly<Record<KnownSessionUpdateKind, true>> = {
  user_message_chunk: true,
  agent_message_chunk: true,
  agent_thought_chunk: true,
  tool_call: true,
  tool_call_update: true,
  plan: true,
  available_commands_update: true,
  current_mode_update: true,
  config_option_update: true,
  session_info_update: true,
  usage_update: true,
};

const decodeSessionUpdate = Schema.decodeUnknownEffect(AcpSchema.SessionNotification);
const decodeSubagentUpdate = Schema.decodeUnknownEffect(SubagentUpdateNotification);

function readSessionUpdateKind(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null || !("update" in payload)) return;
  const update = payload.update;
  if (typeof update !== "object" || update === null || !("sessionUpdate" in update)) return;
  return typeof update.sessionUpdate === "string" ? update.sessionUpdate : undefined;
}

function readSessionId(payload: unknown): string | undefined {
  return typeof payload === "object" &&
    payload !== null &&
    "sessionId" in payload &&
    typeof payload.sessionId === "string"
    ? payload.sessionId
    : undefined;
}

const parseError = (cause: unknown) =>
  new AcpError.AcpProtocolParseError({
    detail: `Invalid ${CLIENT_METHODS.session_update} notification payload`,
    cause,
  });

/**
 * Routes `session/update`:
 * - `subagent_update` decodes with the ACP v1 subagent schema and becomes `SubagentUpdate`.
 * - Kinds the generated schema does not know are logged and dropped, never fatal, so a newer
 *   agent cannot close the connection with an update this client does not understand.
 * - A malformed known kind (or a payload without a kind) keeps failing as a parse error.
 */
export const makeSessionUpdateRouting = (
  dispatchNotification: (
    notification: AcpIncomingNotification,
  ) => Effect.Effect<void, AcpError.AcpError>,
) => {
  const loggedUnknownKinds = new Set<string>();

  const dropUnknownKind = (kind: string, payload: unknown) =>
    Effect.suspend(() => {
      const first = !loggedUnknownKinds.has(kind);
      if (first) loggedUnknownKinds.add(kind);
      const annotations = { sessionUpdate: kind, sessionId: readSessionId(payload) };
      return first
        ? Effect.logWarning("Dropped unsupported ACP session update kind", annotations)
        : Effect.logDebug("Dropped unsupported ACP session update kind", annotations);
    });

  return (payload: unknown): Effect.Effect<void, AcpError.AcpError> => {
    const kind = readSessionUpdateKind(payload);
    if (kind === SUBAGENT_UPDATE_KIND) {
      return decodeSubagentUpdate(payload).pipe(
        Effect.mapError(parseError),
        Effect.flatMap((params) =>
          dispatchNotification({
            _tag: "SubagentUpdate",
            method: CLIENT_METHODS.session_update,
            params,
          }),
        ),
      );
    }
    return decodeSessionUpdate(stripSessionContentFromUpdate(payload)).pipe(
      Effect.matchEffect({
        onSuccess: (params) =>
          dispatchNotification({
            _tag: "SessionUpdate",
            method: CLIENT_METHODS.session_update,
            params,
          }),
        onFailure: (cause) =>
          kind !== undefined && !Object.hasOwn(KNOWN_SESSION_UPDATE_KINDS, kind)
            ? dropUnknownKind(kind, payload)
            : Effect.fail(parseError(cause)),
      }),
    );
  };
};
