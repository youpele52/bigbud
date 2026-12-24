/**
 * Cancels an ACP runtime's live children: deepest first, one depth at a time, concurrently
 * within a depth, all under one deadline so Stop cannot stall. A child whose cancel did not
 * succeed in time is reported as unconfirmed.
 *
 * @module AcpSessionRuntime.subagents.cancel
 */
import { Effect, Exit } from "effect";
import type * as EffectAcpErrors from "effect-acp/errors";

import type {
  AcpRuntimeSubagents,
  AcpSubagentCancelOutcome,
} from "./AcpSessionRuntime.subagents.ts";
import type { AcpSubagentRegistry, AcpSubagentSnapshot } from "./AcpSubagents.ts";

/** Longest one `cancelLive` call takes, however many children there are. */
export const ACP_SUBAGENT_CANCEL_DEADLINE = "8 seconds";
/** Cancel requests in flight at once. */
export const ACP_SUBAGENT_CANCEL_CONCURRENCY = 8;

export function makeAcpSubagentCancel(input: {
  readonly registry: AcpSubagentRegistry;
  readonly cancelSession: (sessionId: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly cancelChild?:
    | ((sessionId: string) => Effect.Effect<AcpSubagentCancelOutcome, EffectAcpErrors.AcpError>)
    | undefined;
  readonly applyVendorSubagent: AcpRuntimeSubagents["applyVendorSubagent"];
}): AcpRuntimeSubagents["cancelLive"] {
  const cancelOne = Effect.fn("cancelAcpSubagent")(function* (
    child: AcpSubagentSnapshot,
    confirmed: Set<string>,
  ) {
    const exit = yield* Effect.exit(
      input.cancelChild
        ? input.cancelChild(child.sessionId)
        : input.cancelSession(child.sessionId).pipe(Effect.as("requested" as const)),
    );
    if (!Exit.isSuccess(exit)) return;
    confirmed.add(child.sessionId);
    // No report follows a child the agent no longer runs. Its outcome is unknown, so it
    // is shown as stopped unless it reported one while the cancel was in flight.
    if (exit.value === "gone" && input.registry.get(child.sessionId)?.state !== "idle")
      yield* input.applyVendorSubagent({
        childSessionId: child.sessionId,
        patch: { state: { state: "idle", stopReason: "cancelled" } },
        rawPayload: { subagentId: child.sessionId, outcome: "gone" },
      });
  });

  return Effect.fn("cancelLiveAcpSubagents")(function* (sessionIds?: ReadonlyArray<string>) {
    const only = sessionIds ? new Set(sessionIds) : undefined;
    const targets = input.registry
      .live()
      .filter((child) => !only || only.has(child.sessionId))
      .toSorted((left, right) => right.depth - left.depth);
    const confirmed = new Set<string>();
    const cancellable = targets.filter((child) => child.cancellable);
    const depths = [...new Set(cancellable.map((child) => child.depth))];
    yield* Effect.forEach(
      depths,
      (depth) =>
        Effect.forEach(
          cancellable.filter((child) => child.depth === depth),
          (child) => cancelOne(child, confirmed),
          { concurrency: ACP_SUBAGENT_CANCEL_CONCURRENCY, discard: true },
        ),
      { discard: true },
    ).pipe(Effect.timeoutOption(ACP_SUBAGENT_CANCEL_DEADLINE));
    return {
      cancelled: targets.filter((child) => confirmed.has(child.sessionId)),
      unconfirmed: targets.filter((child) => !confirmed.has(child.sessionId)),
    };
  });
}
