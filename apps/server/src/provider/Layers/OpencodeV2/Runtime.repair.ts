import type { OpencodeV2Runtime } from "./Runtime.ts";
import type { V2RuntimeSession } from "./Runtime.types.ts";

/**
 * Ask for a repair that reads after now. A repair already running may have read too early, so it
 * queues one more when it finishes. Never invalidates the running snapshot.
 */
export function requestV2FollowUpRepair(runtime: OpencodeV2Runtime, session: V2RuntimeSession) {
  session.repairRequested = true;
  runtime.scheduleRepair(session, false);
}
