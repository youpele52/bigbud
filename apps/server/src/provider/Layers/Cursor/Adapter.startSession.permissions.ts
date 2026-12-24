/**
 * Cursor / Grok Build `session/request_permission` handling.
 *
 * Requests are routed by their `sessionId` when the runtime opted in to subagents (Grok only):
 * a known subagent's request is shown in the parent thread under its name, and a request for
 * any other session is cancelled. A root request after the prompt returned belongs to the
 * agent's own reply, so it opens a provider-initiated turn.
 *
 * @module CursorAdapter.startSession.permissions
 */
import {
  ApprovalRequestId,
  RuntimeRequestId,
  type ProviderApprovalDecision,
  type ThreadId,
} from "@bigbud/contracts";
import { FULL_ACCESS_AUTO_APPROVE_AFTER_MS } from "@bigbud/shared/approvals";
import { Deferred, Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import { noteAcpOutOfTurnActivity, type AcpProviderTurnDeps } from "../../acp/AcpProviderTurns.ts";
import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import { routeAcpRequest } from "../../acp/AcpSubagents.adapter.ts";
import { labelAcpSubagentDetail } from "../../acp/AcpSubagents.events.ts";
import {
  type CursorAdapterLiveOptions,
  type CursorSessionContext,
  type PendingApproval,
  acpPermissionOutcome,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  parsePermissionRequest,
  PROVIDER,
  scheduleFullAccessPermissionAutoApproval,
  selectAutoApprovedPermissionOption,
} from "./Adapter.helpers.ts";
import { logNative } from "./Adapter.startSession.events.ts";

const METHOD = "session/request_permission";

export interface CursorPermissionDeps extends AcpProviderTurnDeps {
  readonly acp: AcpSessionRuntimeShape;
  readonly threadId: ThreadId;
  readonly sessionEpoch: number;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly nativeEventLogger: CursorAdapterLiveOptions["nativeEventLogger"] | undefined;
  /** The session context once `startSession` has built it. */
  readonly getContext: () => CursorSessionContext | undefined;
  /** Auto-approval before the context exists. */
  readonly autoApprove: boolean;
}

export function makeCursorPermissionHandler(deps: CursorPermissionDeps) {
  return (
    params: EffectAcpSchema.RequestPermissionRequest,
  ): Effect.Effect<EffectAcpSchema.RequestPermissionResponse> =>
    Effect.gen(function* () {
      yield* logNative(deps, deps.threadId, METHOD, params);
      const route = yield* routeAcpRequest(deps.acp, params);
      if (route._tag === "Unknown") {
        yield* Effect.logInfo("Permission request for an unknown session; cancelled", {
          threadId: deps.threadId,
          sessionId: params.sessionId,
        });
        return { outcome: { outcome: "cancelled" as const } };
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
      const autoApproveAfterMs =
        (ctx?.autoApprove ?? deps.autoApprove) ? FULL_ACCESS_AUTO_APPROVE_AFTER_MS : undefined;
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
          ...(autoApproveAfterMs !== undefined ? { autoApproveAfterMs } : {}),
        }),
      );
      if (autoApproveAfterMs !== undefined) {
        scheduleFullAccessPermissionAutoApproval({
          requestId,
          pendingApprovals: deps.pendingApprovals,
          stopped: () => deps.getContext()?.stopped ?? false,
          decision,
        });
      }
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
