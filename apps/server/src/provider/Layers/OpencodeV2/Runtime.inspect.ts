import type { ThreadId, TurnId } from "@bigbud/contracts";
import type { OpencodeV2Runtime } from "./Runtime.ts";
import { correlatedProjection, readV2Messages } from "./Runtime.projection.ts";
import { pendingV2Interactions } from "./Runtime.interactions.ts";
import { v2Request } from "./Client.ts";
import { openV2ProviderTurnId, v2ProviderTurnResult } from "./Runtime.providerTurns.ts";
import { isV2ParentActive } from "./Runtime.providerTurns.native.ts";

/** Inspection shares the ordinary execution/owner queue and never authorizes native cleanup. */
export function inspectV2Turn(runtime: OpencodeV2Runtime, threadId: ThreadId, turnId: TurnId) {
  const session = runtime.get(threadId);
  return runtime.withSession(threadId, async () => {
    const providerTurn = openV2ProviderTurnId(session) === turnId;
    await runtime.reconcile(session);
    const observedAt = new Date().toISOString();
    const result = v2ProviderTurnResult(session, turnId);
    if (result)
      return {
        status: result === "interrupted" ? ("unavailable" as const) : result,
        observedAt,
        ...(result === "completed"
          ? { completionEvidence: { source: "v2.provider-turn" } }
          : { errorEvidence: { source: "v2.provider-turn" } }),
      };
    if (providerTurn || openV2ProviderTurnId(session) === turnId) {
      if ((await pendingV2Interactions(session)).length)
        return { status: "waiting-for-user" as const, observedAt };
      return {
        status: (await isV2ParentActive(session)) ? ("running" as const) : ("unavailable" as const),
        observedAt,
      };
    }
    if (!session.row || session.row.turnId !== turnId)
      return { status: "missing" as const, observedAt };
    const projection = correlatedProjection(session, await readV2Messages(session));
    if (projection?.idle && session.row.state === "terminal")
      return {
        status:
          projection.idle.outcome === "succeeded"
            ? ("completed" as const)
            : projection.idle.outcome === "failed"
              ? ("failed" as const)
              : ("unavailable" as const),
        observedAt,
        ...(projection.idle.outcome === "succeeded"
          ? { completionEvidence: { source: "v2.correlated-idle" } }
          : { errorEvidence: { source: "v2.correlated-idle" } }),
      };
    if ((await pendingV2Interactions(session)).length)
      return { status: "waiting-for-user" as const, observedAt };
    const active = await v2Request("session.active", (signal) =>
      session.lease.process.client.session.active({ signal }),
    );
    return {
      status:
        active[session.native.id] && projection ? ("running" as const) : ("unavailable" as const),
      observedAt,
    };
  });
}
