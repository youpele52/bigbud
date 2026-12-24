/**
 * OpenCode V2 replies the parent starts on its own after a subagent report.
 *
 * Runs at the end of reconcile once the latest user turn is terminal and delivered. Each
 * projected busy period becomes its own provider-initiated turn (shared
 * `makeProviderInitiatedTurnStart`), with deterministic turn and event IDs derived from native
 * message IDs. Nothing new is persisted: after a restart the turns after the latest admission are
 * rebuilt from native history, and content events keep their native IDs, so each reply appears
 * once. A turn already recorded as completed is not emitted again.
 *
 * @module OpencodeV2Runtime.providerTurns
 */
import { EventId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { SessionMessageInfo } from "@opencode/client";
import { Effect } from "effect";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import type { V2TurnProjection } from "./Runtime.background.projection.ts";
import { makeProviderInitiatedTurnStart } from "../../providerInitiatedTurns.ts";
import {
  correlatedProjection,
  projectionEvents,
  readV2Messages,
  runtimeEventBase,
} from "./Runtime.projection.ts";
import { isV2AssistantSettled } from "./Projection.ts";
import { v2NativeFailureMessage } from "./Runtime.failure.ts";
import {
  projectV2ProviderInitiatedTurns,
  type V2ProviderInitiatedInterval,
} from "./Runtime.providerTurns.projection.ts";
import {
  isV2ParentActive,
  readGoneV2Subagents,
  V2_EXECUTION_ALREADY_ACTIVE,
} from "./Runtime.providerTurns.native.ts";

type V2ProviderTurnResult = "completed" | "failed" | "interrupted";

interface V2ProviderTurnState {
  /** Children launched by this parent whose report has not arrived (native history). */
  subagents: ReadonlySet<string>;
  /** Unreported children OpenCode no longer runs or queues a report for. */
  gone: ReadonlySet<string>;
  open?: { readonly id: string; readonly turnId: TurnId; stopped?: true };
  /** Native interval ID to its result; `undefined` when it was recorded before this owner. */
  readonly closed: Map<string, V2ProviderTurnResult | undefined>;
}

const states = new WeakMap<V2RuntimeSession, V2ProviderTurnState>();
const EMPTY: ReadonlySet<string> = new Set();

function state(session: V2RuntimeSession): V2ProviderTurnState {
  let value = states.get(session);
  if (!value) {
    value = { subagents: EMPTY, gone: EMPTY, closed: new Map() };
    states.set(session, value);
  }
  return value;
}

/** Children the parent's native history still expects a report from. */
export function pendingV2Subagents(session: V2RuntimeSession): ReadonlySet<string> {
  return states.get(session)?.subagents ?? EMPTY;
}

/** The provider-initiated turn currently open on this parent, if any. */
export function openV2ProviderTurnId(session: V2RuntimeSession): TurnId | undefined {
  return states.get(session)?.open?.turnId;
}

/** Unreported children OpenCode no longer runs or queues: their report will never arrive. */
export function goneV2Subagents(session: V2RuntimeSession): ReadonlySet<string> {
  return states.get(session)?.gone ?? EMPTY;
}

/** Stop was acknowledged: the open provider turn closes once the parent is inactive. */
export function noteV2ProviderTurnStop(session: V2RuntimeSession) {
  const open = states.get(session)?.open;
  if (open) open.stopped = true;
}

/** How a provider-initiated turn closed under this owner. */
export function v2ProviderTurnResult(session: V2RuntimeSession, turnId: TurnId) {
  for (const [id, result] of states.get(session)?.closed ?? [])
    if (turnIdFor(session, id) === turnId) return result;
  return undefined;
}

export function hasV2ProviderTurnWork(session: V2RuntimeSession): boolean {
  const value = states.get(session);
  return Boolean(value && (value.subagents.size > value.gone.size || value.open));
}

const turnIdFor = (session: V2RuntimeSession, id: string) =>
  TurnId.make(`opencodeV2:${session.native.id}:${id}`);

async function closeTurn(
  runtime: OpencodeV2Runtime,
  session: V2RuntimeSession,
  turn: Pick<V2ProviderInitiatedInterval, "id" | "assistants" | "idle">,
  turnId: TurnId,
  validate?: () => void,
  outcome = turn.idle?.outcome,
) {
  const result =
    outcome === "failed" ? "failed" : outcome === "interrupted" ? "interrupted" : "completed";
  const last = turn.assistants.at(-1);
  await runtime.emit(
    session,
    {
      ...runtimeEventBase(session, `provider-turn-end:${turn.id}`),
      turnId,
      type: "turn.completed",
      payload: {
        state: result,
        ...(result === "failed" ? { errorMessage: v2NativeFailureMessage(last) } : {}),
        totalCostUsd: turn.assistants.reduce((sum, message) => sum + (message.cost ?? 0), 0),
      },
    },
    validate,
  );
  const current = state(session);
  current.closed.set(turn.id, result);
  if (current.open?.id === turn.id) delete current.open;
  session.session = { ...session.session, status: "ready", activeTurnId: undefined };
}

/** Emit provider-initiated turns after the latest closed user turn. Throws when unrecognised. */
export async function reconcileV2ProviderInitiatedTurns(
  runtime: OpencodeV2Runtime,
  session: V2RuntimeSession,
  messages: readonly SessionMessageInfo[],
  projection: V2TurnProjection,
  validate: () => void,
): Promise<readonly SessionMessageInfo[]> {
  const current = state(session);
  const row = session.row;
  if (
    !row ||
    row.state !== "terminal" ||
    !session.terminalDelivered ||
    projection.end === undefined
  ) {
    current.subagents = projection.subagents ?? EMPTY;
    return [];
  }
  const trailing = projectV2ProviderInitiatedTurns(
    messages.slice(projection.end + 1),
    projection.subagents ?? EMPTY,
    session.native.location.directory,
  );
  if (!trailing)
    throw new Error("V2 native reply after a subagent report is unrecognised; no new turn shown.");
  current.subagents = trailing.subagents;
  current.gone = await Effect.runPromise(
    readGoneV2Subagents(runtime, session, trailing.subagents, messages),
  );
  validate();
  const assistants: SessionMessageInfo[] = [];
  for (const turn of trailing.turns) {
    assistants.push(...turn.assistants);
    if (current.closed.has(turn.id)) continue;
    const turnId = turnIdFor(session, turn.id);
    if (current.open?.id !== turn.id) {
      const recorded = await runtime.options.providerTurnCompleted?.(session.threadId, turnId);
      validate();
      if (recorded) {
        for (const message of turn.assistants) session.messages.set(message.id, message);
        current.closed.set(turn.id, undefined);
        continue;
      }
      await runtime.emit(
        session,
        makeProviderInitiatedTurnStart({
          provider: "opencodeV2",
          eventId: EventId.make(`v2:${session.native.id}:provider-turn-start:${turn.id}`),
          threadId: session.threadId,
          turnId,
          createdAt: new Date().toISOString(),
          rawSource: "opencodeV2.client.reconciliation",
          sessionEpoch: session.epoch,
          providerRefs: { providerTurnId: turn.id },
          payload: { model: session.model.id },
        }),
        validate,
      );
      current.open = { id: turn.id, turnId };
      session.session = { ...session.session, status: "running", activeTurnId: turnId };
    }
    for (const message of turn.assistants) session.messages.set(message.id, message);
    const view = { ...session, row: { ...row, turnId } };
    for (const event of projectionEvents(view, turn.assistants))
      await runtime.emit(session, event, validate);
    const settled = turn.assistants.every(isV2AssistantSettled) && !turn.assistants.at(-1)?.retry;
    if (turn.superseded || (turn.idle && settled)) {
      await closeTurn(runtime, session, turn, turnId, validate);
      continue;
    }
    // Stop and an aborted step can end a reply without any idle marker.
    const aborted = turn.assistants.at(-1)?.error?.type === "aborted" && settled;
    if (turn.idle || !(current.open?.stopped || aborted) || (await isV2ParentActive(session)))
      break;
    validate();
    await closeTurn(runtime, session, turn, turnId, validate, "interrupted");
  }
  return assistants;
}

/**
 * Before a new user admission: show any reply the parent finished on its own, then close a
 * still-open provider-initiated turn as completed. A parent still replying refuses the send, so
 * no output is lost between turns. The new turn is projected from its own admission, so
 * unrecognised earlier history never blocks it.
 */
export async function settleV2ProviderTurnsForSend(
  runtime: OpencodeV2Runtime,
  session: V2RuntimeSession,
  validate: () => void,
) {
  if (!hasV2ProviderTurnWork(session)) return;
  try {
    const messages = await readV2Messages(session);
    validate();
    const projection = correlatedProjection(session, messages);
    if (projection)
      await reconcileV2ProviderInitiatedTurns(runtime, session, messages, projection, validate);
  } catch {
    validate();
  }
  const open = states.get(session)?.open;
  if (!open) return;
  const active = await isV2ParentActive(session);
  validate();
  if (active) throw new Error(V2_EXECUTION_ALREADY_ACTIVE);
  await closeTurn(runtime, session, { id: open.id, assistants: [] }, open.turnId, validate);
}
