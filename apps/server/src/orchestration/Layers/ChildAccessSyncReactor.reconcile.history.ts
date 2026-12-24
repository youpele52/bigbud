/**
 * Classifies a pre-existing child from its own mode history for the one-time reconcile
 * (child-access-follows-parent plan, step 6).
 *
 * A child was "set by you" only when a user-issued Access change (command ID not `server:` /
 * `provider:`, and not part of a turn start or message send) actually changed its access: its
 * level, or an access-carrying option. A Chat/Plan toggle or a non-access group change keeps
 * it following. A history that already carries an `accessSource` was classified live.
 *
 * One indexed scan of the child's mode events serves both questions.
 *
 * @module ChildAccessSyncReactor.reconcile.history
 */
import type { ProviderInteractionMode, RuntimeMode } from "@bigbud/contracts";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import type { ServerProviderModeGroup } from "@bigbud/contracts/server/server.providerModes.ts";
import { legacyModeSelectionResetFor } from "@bigbud/shared/providerModes";
import type * as SqlClient from "effect/sql/SqlClient";

import { isUntrustedCommandId } from "../../orchestration-tools/ThreadCoordinationConfirmation.trust.ts";
import { accessRequestChanges, type ThreadAccessState } from "../threadAccess.logic.ts";

export interface AccessHistoryRow {
  readonly type: string;
  readonly commandId: string | null;
  readonly payload: string;
  readonly turnShared: number;
}

export type AccessHistoryClass = "stamped" | "user" | "following";

type ModeState = Omit<ThreadAccessState, "provider">;

interface ModePayload {
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly selection?: ProviderModeSelection;
  readonly pendingSelection?: ProviderModeSelection | null;
  readonly providerModeSelection?: ProviderModeSelection | null;
  readonly accessSource?: string;
}

/** The child's mode events in order, each with whether a turn start shares its command ID. */
export const readAccessHistory = (sql: SqlClient.SqlClient, threadId: string) =>
  sql<AccessHistoryRow>`
    SELECT
      e.event_type AS "type",
      e.command_id AS "commandId",
      e.payload_json AS "payload",
      EXISTS (
        SELECT 1 FROM orchestration_events o
        WHERE o.command_id = e.command_id
          AND o.aggregate_kind = 'thread' AND o.stream_id = e.stream_id
          AND o.event_type IN ('thread.turn-start-requested', 'thread.message-sent')
      ) AS "turnShared"
    FROM orchestration_events e
    WHERE e.aggregate_kind = 'thread' AND e.stream_id = ${threadId}
      AND e.event_type IN (
        'thread.created',
        'thread.runtime-mode-set',
        'thread.interaction-mode-set',
        'thread.provider-modes-set'
      )
    ORDER BY e.stream_version
  `;

function parsePayload(row: AccessHistoryRow): ModePayload {
  try {
    const value: unknown = JSON.parse(row.payload);
    return typeof value === "object" && value !== null ? (value as ModePayload) : {};
  } catch {
    return {};
  }
}

/** The confirmed modes after one event, as the projector applies them. */
function applyModeEvent(state: ModeState, type: string, payload: ModePayload): ModeState {
  switch (type) {
    case "thread.runtime-mode-set":
    case "thread.interaction-mode-set": {
      const change = {
        ...(payload.runtimeMode ? { runtimeMode: payload.runtimeMode } : {}),
        ...(payload.interactionMode ? { interactionMode: payload.interactionMode } : {}),
      };
      return { ...state, ...legacyModeSelectionResetFor(state, change), ...change };
    }
    case "thread.provider-modes-set":
      return {
        runtimeMode: payload.runtimeMode ?? state.runtimeMode,
        interactionMode: payload.interactionMode ?? state.interactionMode,
        providerModeSelection: payload.selection ?? null,
      };
    default:
      return state;
  }
}

/** Whether a user-issued access event changed the access the child had before it. */
function userEventChangedAccess(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  state: ModeState | undefined,
  type: string,
  payload: ModePayload,
): boolean {
  // Without a baseline, keep the earlier rule: any explicit Access change counts.
  if (state === undefined || payload.runtimeMode === undefined) return true;
  const selection = payload.pendingSelection ?? payload.selection;
  return accessRequestChanges(groups, state, {
    runtimeMode: payload.runtimeMode,
    ...(type === "thread.provider-modes-set" && selection ? { selection } : {}),
  });
}

export function classifyAccessHistory(
  groups: ReadonlyArray<ServerProviderModeGroup>,
  rows: ReadonlyArray<AccessHistoryRow>,
): AccessHistoryClass {
  let state: ModeState | undefined;
  let userSet = false;
  for (const row of rows) {
    const payload = parsePayload(row);
    if (row.type === "thread.created") {
      if (payload.runtimeMode && payload.interactionMode) {
        state = {
          runtimeMode: payload.runtimeMode,
          interactionMode: payload.interactionMode,
          providerModeSelection: payload.providerModeSelection ?? null,
        };
      }
      continue;
    }
    const isAccessEvent =
      row.type === "thread.runtime-mode-set" || row.type === "thread.provider-modes-set";
    if (isAccessEvent && payload.accessSource !== undefined) return "stamped";
    if (
      isAccessEvent &&
      !userSet &&
      !isUntrustedCommandId(row.commandId) &&
      row.turnShared !== 1 &&
      userEventChangedAccess(groups, state, row.type, payload)
    ) {
      userSet = true;
    }
    if (state) state = applyModeEvent(state, row.type, payload);
  }
  return userSet ? "user" : "following";
}
