import { Effect } from "effect";

import type { MuseAdapterShape } from "../../Services/Muse/Adapter.ts";
import { museValidationError } from "./Client.errors.ts";
import type { MuseAdapterContext } from "./Adapter.types.ts";
import { mapMuseRequestError } from "./Client.errors.ts";
import { validateMuseAck } from "./Adapter.interactions.ts";
import { runningMuseSubagentId } from "./Adapter.stream.subagents.ts";

/**
 * Exact-turn Stop: queued submissions are reclaimed with exact-ID
 * `turn/unqueue`; running turns use the Phase 0-qualified exact-ID
 * `turn/cancel`. Neither acknowledgement is the outcome — the terminal or
 * reclaim notification settles the turn.
 */
export const makeMuseInterruptTurn = (ctx: MuseAdapterContext): MuseAdapterShape["interruptTurn"] =>
  Effect.fn("Muse.interruptTurn")(function* (threadId, turnId) {
    const session = yield* ctx.getSession(threadId);
    const target = turnId ?? session.activeTurnId;
    if (!target)
      return yield* museValidationError(
        "interruptTurn",
        "No active Muse turn to stop.",
        "invalid-request",
      );
    const cid = session.transport.mintCommandId();
    // Queued work is reclaimed by exact ID; running work uses the Phase 0
    // qualified turn/cancel (ack is admission, not the outcome).
    const method = session.queuedTurns.has(String(target)) ? "turn/unqueue" : "turn/cancel";
    const raw = yield* Effect.tryPromise({
      try: () =>
        session.transport.command(
          method,
          { commandId: cid, sessionId: session.nativeSessionId, turnId: target },
          cid,
        ),
      catch: (error) => mapMuseRequestError(method, error, "unsafe-to-replay"),
    });
    yield* Effect.try({
      try: () => validateMuseAck(raw, method, cid, { turnId: target }),
      catch: (cause) => mapMuseRequestError(method, cause, "unsafe-to-replay"),
    });
  });

/**
 * Per-subagent Stop (D3) through `subagent/stop` (SDK 1.4.14 `SubagentOwnerReasonParams`).
 * The native task ID is the subagent item's `itemId`; the acknowledgement is admission only,
 * and the item's terminal `cancelled` status settles the row.
 */
export const makeMuseStopSubagent = (
  ctx: MuseAdapterContext,
): NonNullable<MuseAdapterShape["stopSubagent"]> =>
  Effect.fn("Muse.stopSubagent")(function* (threadId, nativeTaskId) {
    const session = yield* ctx.getSession(threadId);
    const subagentId = runningMuseSubagentId(session, nativeTaskId);
    if (!subagentId) {
      const record = session.subagents?.get(nativeTaskId);
      return yield* museValidationError(
        "subagent/stop",
        !record
          ? "Muse has not reported that subagent in this session (not running here), so no stop was sent."
          : record.running
            ? "Muse reported no ID to stop this subagent with, so no stop was sent."
            : "That subagent is not running in this session.",
        "invalid-request",
      );
    }
    const method = "subagent/stop";
    const cid = session.transport.mintCommandId();
    const raw = yield* Effect.tryPromise({
      try: () =>
        session.transport.command(
          method,
          { commandId: cid, sessionId: session.nativeSessionId, subagentId },
          cid,
        ),
      catch: (error) => mapMuseRequestError(method, error, "unsafe-to-replay"),
    });
    yield* Effect.try({
      try: () => validateMuseAck(raw, method, cid, {}),
      catch: (cause) => mapMuseRequestError(method, cause, "unsafe-to-replay"),
    });
  });
