/**
 * Read-only native checks behind provider-initiated turns.
 *
 * @module OpencodeV2Runtime.providerTurns.native
 */
import { v2Request } from "./Client.ts";
import type { SessionMessageInfo } from "@opencode/client";
import { Effect } from "effect";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";
import { readV2Messages } from "./Runtime.projection.ts";
import { requestV2FollowUpRepair } from "./Runtime.repair.ts";
import { v2SubagentReport } from "./Runtime.subagents.ledger.ts";

export const V2_EXECUTION_ALREADY_ACTIVE =
  "V2 native execution is already active; no queued duplicate work.";

const readActive = (session: V2RuntimeSession) =>
  v2Request("session.active", (signal) => session.lease.process.client.session.active({ signal }));

export async function isV2ParentActive(session: V2RuntimeSession) {
  return Boolean((await readActive(session))[session.native.id]);
}

const reportCount = (messages: readonly SessionMessageInfo[], childId: string) =>
  messages.filter((message) => v2SubagentReport(message)?.childId === childId).length;

/**
 * Unreported children that OpenCode neither runs nor has a report queued for, such as one whose
 * report Stop cancelled. A report can be delivered between the caller's history read and these
 * reads, so history and parent activity are confirmed again before a child counts as gone. A
 * failed read keeps every child pending.
 */
export const readGoneV2Subagents = Effect.fn("readGoneV2Subagents")(function* (
  runtime: OpencodeV2Runtime,
  session: V2RuntimeSession,
  pending: ReadonlySet<string>,
  messages: readonly SessionMessageInfo[],
) {
  const none: ReadonlySet<string> = new Set();
  if (!pending.size) return none;
  return yield* Effect.tryPromise(async (): Promise<ReadonlySet<string>> => {
    const active = await readActive(session);
    const inbox = await v2Request("session.inbox.list", (signal) =>
      session.lease.process.client.session.inbox.list({ sessionID: session.native.id }, { signal }),
    );
    const queued = new Set(
      inbox.flatMap((item) =>
        item.type === "synthetic" ? [String(item.payload.metadata?.childID)] : [],
      ),
    );
    const missing = [...pending].filter((id) => !active[id] && !queued.has(id));
    if (!missing.length) return none;
    const fresh = await readV2Messages(session);
    // An active parent may still be receiving it; the bounded poll checks again.
    if (await isV2ParentActive(session)) return none;
    const gone = missing.filter((id) => reportCount(fresh, id) === reportCount(messages, id));
    if (gone.length < missing.length) requestV2FollowUpRepair(runtime, session);
    return new Set(gone);
  }).pipe(Effect.orElseSucceed(() => none));
});

/** A subagent report past a turn's closing idle wakes the parent into its own later reply. */
export const isV2SubagentWake = (message: Parameters<typeof v2SubagentReport>[0] | undefined) =>
  Boolean(message && v2SubagentReport(message));
