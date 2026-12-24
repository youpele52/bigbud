import { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import { visibleAssistantText } from "@bigbud/shared/voiceReadback";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isRoutableProviderSelection } from "../provider/providerSelectionCompatibility.ts";

export type SummaryOriginResolver = (input: {
  readonly threadId: string;
  readonly turnId: string;
  readonly sessionEpoch: number;
  readonly text: string;
}) => Promise<ModelSelection | null>;

const decodeSelection = Schema.decodeUnknownExit(Schema.fromJsonString(ModelSelection), {
  onExcessProperty: "error",
});

export const makeSummaryOriginResolver = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const resolve: SummaryOriginResolver = async ({ threadId, turnId, sessionEpoch, text }) => {
    if (!text.trim() || !Number.isSafeInteger(sessionEpoch) || sessionEpoch < 0) return null;

    // One snapshot. The request key is the same as migration 157. Only the original
    // request retains route options; never infer them from today's thread or session.
    const rows = await Effect.runPromise(sql<{
      selection: string;
      provider: string;
      model: string;
      messages: string;
    }>`
      WITH turn AS (
        SELECT pending_message_id, requested_at, usage_provider, usage_model
        FROM projection_turns
        WHERE thread_id = ${threadId} AND turn_id = ${turnId}
          AND state = 'completed' AND terminal_outcome = 'completed'
      ), evidence AS MATERIALIZED (
        -- Live summaries only: bound the stream index walk, even for missing evidence.
        SELECT sequence, event_type, payload_json
        FROM orchestration_events INDEXED BY idx_orch_events_stream_sequence
        WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
          AND sequence > coalesce((
            SELECT sequence FROM orchestration_events
            WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
            ORDER BY sequence DESC LIMIT 1 OFFSET 8192
          ), 0)
          AND event_type IN ('thread.turn-start-requested', 'thread.turn-settled')
      ), requests AS (
        SELECT sequence, CASE
          WHEN json_type(payload_json, '$.modelSelection') IS NOT NULL
            THEN json_extract(payload_json, '$.modelSelection')
          -- A turn inheriting its model has only immutable usage attribution.
          -- This is sufficient only for providers without sub-provider routing.
          WHEN usage_provider IN ('cliProxy', 'codex', 'claudeAgent')
            AND json_type(payload_json, '$.usageAttribution') = 'object'
            THEN json_object('provider', usage_provider, 'model', usage_model)
        END AS selection,
          usage_provider AS provider, usage_model AS model
        FROM turn CROSS JOIN evidence
        WHERE event_type = 'thread.turn-start-requested'
          AND json_extract(payload_json, '$.threadId') = ${threadId}
          AND json_extract(payload_json, '$.messageId') = pending_message_id
          AND json_extract(payload_json, '$.createdAt') = requested_at
          AND (json_type(payload_json, '$.usageAttribution') IS NULL OR (
            json_extract(payload_json, '$.usageAttribution.provider') = usage_provider AND
            json_extract(payload_json, '$.usageAttribution.model') = usage_model
          ))
        LIMIT 2
      ), settlements AS (
        SELECT sequence, json_extract(payload_json, '$.sessionEpoch') AS epoch,
          json_extract(payload_json, '$.outcome') AS outcome
        FROM evidence
        WHERE event_type = 'thread.turn-settled'
          AND json_extract(payload_json, '$.threadId') = ${threadId}
          AND json_extract(payload_json, '$.turnId') = ${turnId}
        LIMIT 2
      ), parts AS MATERIALIZED (
        -- The renderer joins with two newlines. More than 32769 parts cannot fit
        -- its 64 KiB window, even if every message is empty.
        SELECT rowid AS id, is_streaming, length(CAST(text AS BLOB)) AS bytes
        FROM projection_thread_messages INDEXED BY idx_projection_usage_messages_turn
        WHERE thread_id = ${threadId} AND turn_id = ${turnId} AND role = 'assistant'
        LIMIT 32770
      ), reply AS (
        -- Projection upserts retain rowid, matching first arrival even for tied timestamps.
        SELECT json_group_array(m.text ORDER BY p.id) AS messages
        FROM parts p JOIN projection_thread_messages m ON m.rowid = p.id
        WHERE (SELECT max(is_streaming) = 0 AND sum(bytes + 2) <= 65538 FROM parts)
      )
      SELECT selection, provider, model, messages FROM requests, settlements, reply
      WHERE (SELECT count(*) FROM requests) = 1 AND (SELECT count(*) FROM settlements) = 1
        AND requests.sequence < settlements.sequence
        AND outcome = 'completed' AND epoch = ${sessionEpoch}
    `).catch(() => []);
    const row = rows[0];
    if (!row) return null;
    const decoded = decodeSelection(row.selection);
    if (decoded._tag !== "Success") return null;
    const selection = decoded.value;
    if (
      selection.provider !== row.provider ||
      selection.model !== row.model ||
      !isRoutableProviderSelection(selection)
    )
      return null;
    const messages: string[] = JSON.parse(row.messages);
    return messages.map((message) => visibleAssistantText(message)).join("\n\n") === text
      ? selection
      : null;
  };
  return resolve;
});
