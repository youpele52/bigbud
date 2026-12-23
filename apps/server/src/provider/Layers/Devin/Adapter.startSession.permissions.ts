/**
 * Devin `session/request_permission` handling.
 *
 * Requests are routed by their `sessionId` (plan Phase 4, step 4): the root session behaves as
 * before; a known subagent's request is shown in the parent thread under the subagent's name
 * and answered through the same JSON-RPC response; a request for any other session is
 * cancelled. A root request that arrives after the prompt returned opens a provider-initiated
 * turn, so the approval belongs to the agent's own reply.
 *
 * @module DevinAdapter.startSession.permissions
 */
import {
  ApprovalRequestId,
  RuntimeRequestId,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@bigbud/contracts";
import { Deferred, Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import { noteAcpOutOfTurnActivity, type AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { labelAcpSubagentDetail } from "../../acp/AcpSubagents.events.ts";
import {
  type DevinAdapterLiveOptions,
  type DevinSessionContext,
  type PendingApproval,
  acpPermissionOutcome,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  parsePermissionRequest,
  PROVIDER,
  selectAutoApprovedPermissionOption,
} from "./Adapter.helpers.ts";
import { logNative } from "./Adapter.startSession.events.ts";

const METHOD = "session/request_permission";
const CANCELLED = { outcome: { outcome: "cancelled" as const } };

export interface DevinPermissionDeps extends AcpProviderTurnDeps {
  readonly acp: AcpSessionRuntimeShape;
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly nativeEventLogger: DevinAdapterLiveOptions["nativeEventLogger"] | undefined;
  /** The session context once `startSession` has built it. */
  readonly getContext: () => DevinSessionContext | undefined;
  /** Auto-approval before the context exists. */
  readonly autoApprove: boolean;
}

export function makeDevinPermissionHandler(deps: DevinPermissionDeps) {
  return (
    params: EffectAcpSchema.RequestPermissionRequest,
  ): Effect.Effect<EffectAcpSchema.RequestPermissionResponse> =>
    Effect.gen(function* () {
      yield* logNative(deps, deps.threadId, METHOD, params);
      const route = yield* routeAcpRequest(deps.acp, params);
      if (route._tag === "Unknown") {
        yield* Effect.logInfo("Devin permission request for an unknown session; cancelled", {
          threadId: deps.threadId,
          sessionId: params.sessionId,
        });
        return CANCELLED;
      }
      const ctx = deps.getContext();
      if (ctx?.autoApprove ?? deps.autoApprove) {
        const autoApprovedOptionId = selectAutoApprovedPermissionOption(params);
        if (autoApprovedOptionId !== undefined) {
          return { outcome: { outcome: "selected" as const, optionId: autoApprovedOptionId } };
        }
      }
      const permissionRequest = parsePermissionRequest(params);
      const turnId =
        route._tag === "Root" &&
        ctx !== undefined &&
        ctx.activeTurnId === undefined &&
        deps.acp.subagents?.isOutOfTurn()
          ? yield* noteAcpOutOfTurnActivity(deps, ctx)
          : ctx?.activeTurnId;
      const detail = permissionRequest.detail ?? JSON.stringify(params).slice(0, 2000);
      const requestId = ApprovalRequestId.make(crypto.randomUUID());
      const runtimeRequestId = RuntimeRequestId.make(requestId);
      const decision = yield* Deferred.make<ProviderApprovalDecision>();
      deps.pendingApprovals.set(requestId, { decision, kind: permissionRequest.kind });
      yield* deps.offerRuntimeEvent(
        makeAcpRequestOpenedEvent({
          stamp: yield* deps.makeEventStamp(),
          session: { sessionEpoch: deps.sessionEpoch },
          provider: PROVIDER,
          threadId: deps.threadId,
          turnId,
          requestId: runtimeRequestId,
          permissionRequest,
          detail: route._tag === "Child" ? labelAcpSubagentDetail(route.subagent, detail) : detail,
          args: params,
          source: "acp.jsonrpc",
          method: METHOD,
          rawPayload: params,
        }),
      );
      const resolved = yield* Deferred.await(decision);
      deps.pendingApprovals.delete(requestId);
      yield* deps.offerRuntimeEvent(
        makeAcpRequestResolvedEvent({
          stamp: yield* deps.makeEventStamp(),
          session: { sessionEpoch: deps.sessionEpoch },
          provider: PROVIDER,
          threadId: deps.threadId,
          turnId: deps.getContext()?.activeTurnId,
          requestId: runtimeRequestId,
          permissionRequest,
          decision: resolved,
        }),
      );
      return {
        outcome:
          resolved === "cancel"
            ? ({ outcome: "cancelled" } as const)
            : { outcome: "selected" as const, optionId: acpPermissionOutcome(resolved) },
      };
    });
}
