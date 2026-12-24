/**
 * Antigravity `session/request_permission` handling (plan D4, Phase 3 adapter behaviour 4–5).
 *
 * Order: an unknown session, or no turn for a root request → `cancelled` (a subagent's request
 * is shown under its name, even with no turn); an `interaction_` request (older agy questions)
 * → a user-input question, never approved by policy; otherwise the runtime-mode policy decides
 * allow-once, reject, or asking the user. `allow_always` is never sent.
 *
 * @module AntigravityAdapter.permissions
 */
import {
  ApprovalRequestId,
  RuntimeRequestId,
  type ProviderApprovalDecision,
  type RuntimeMode,
} from "@bigbud/contracts";
import { Deferred, Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import type { AcpSessionRuntimeShape } from "../../acp/AcpSessionRuntime.ts";
import {
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
} from "../../acp/AcpCoreRuntimeEvents.ts";
import { parsePermissionRequest } from "../../acp/AcpRuntimeModel.ts";
import {
  labelAcpSubagentDetail,
  labelAcpSubagentQuestions,
} from "../../acp/AcpSubagents.events.ts";
import type { PendingApproval } from "../../acp/acpPendingRequests.ts";
import { acpPermissionDisposition } from "../../acp/acpPermissionPolicy.ts";
import type { AcpWorkspaceRoots } from "../../acp/acpPermissionPolicy.paths.ts";
import {
  ANTIGRAVITY_CANCELLED_PERMISSION,
  ANTIGRAVITY_EDIT_PATH_KEYS,
  antigravityApprovalDetail,
  antigravityPermissionQuestion,
  antigravityPermissionQuestionReply,
  antigravityPermissionReply,
  antigravityPolicyReply,
  isAntigravityQuestionPermissionRequest,
} from "../../acp/AntigravityProtocol.permissions.ts";
import { PROVIDER } from "./Adapter.helpers.ts";
import {
  askAntigravityUser,
  resolveAntigravityRequest,
  type AntigravityQuestionDeps,
} from "./Adapter.questions.ts";

const METHOD = "session/request_permission";

export interface AntigravityPermissionDeps extends AntigravityQuestionDeps {
  readonly acp: Pick<AcpSessionRuntimeShape, "takeRawPermissionRequest">;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly runtimeMode: RuntimeMode;
  readonly roots: AcpWorkspaceRoots;
}

export function makeAntigravityPermissionHandler(deps: AntigravityPermissionDeps) {
  return (
    params: EffectAcpSchema.RequestPermissionRequest,
  ): Effect.Effect<EffectAcpSchema.RequestPermissionResponse> =>
    Effect.gen(function* () {
      // Always take the raw request so captured params never accumulate.
      const raw = yield* deps.acp.takeRawPermissionRequest(params.toolCall.toolCallId);
      const target = yield* resolveAntigravityRequest(deps, params);
      if (target._tag === "Cancel") {
        yield* Effect.logInfo(`Antigravity permission request with ${target.reason}; cancelled`, {
          threadId: deps.threadId,
          toolCallId: params.toolCall.toolCallId,
        });
        return ANTIGRAVITY_CANCELLED_PERMISSION;
      }
      const { turnId, subagent } = target;

      if (isAntigravityQuestionPermissionRequest(params)) {
        const question = antigravityPermissionQuestion(params);
        if (!question) return ANTIGRAVITY_CANCELLED_PERMISSION;
        const answers = yield* askAntigravityUser(deps, {
          turnId,
          questions: labelAcpSubagentQuestions(subagent, [question]),
          method: METHOD,
          payload: params,
        });
        return antigravityPermissionQuestionReply(params, answers);
      }

      const disposition = acpPermissionDisposition(
        deps.runtimeMode,
        { ...params, subject: raw?.subject },
        deps.roots,
        { extraRawInputPathKeys: ANTIGRAVITY_EDIT_PATH_KEYS },
      );
      const automatic = antigravityPolicyReply(params, disposition);
      if (automatic !== undefined) return automatic;

      const permissionRequest = parsePermissionRequest(params);
      const labelDetail = (detail: string) =>
        subagent ? labelAcpSubagentDetail(subagent, detail) : detail;
      const requestId = ApprovalRequestId.make(crypto.randomUUID());
      const runtimeRequestId = RuntimeRequestId.make(requestId);
      const decision = yield* Deferred.make<ProviderApprovalDecision>();
      deps.pendingApprovals.set(requestId, { decision, kind: permissionRequest.kind });
      const resolved = yield* Effect.gen(function* () {
        yield* deps.offerRuntimeEvent(
          makeAcpRequestOpenedEvent({
            stamp: yield* deps.makeEventStamp(),
            session: { sessionEpoch: deps.sessionEpoch },
            provider: PROVIDER,
            threadId: deps.threadId,
            turnId,
            requestId: runtimeRequestId,
            permissionRequest,
            detail: labelDetail(
              antigravityApprovalDetail(params) ??
                permissionRequest.detail ??
                JSON.stringify(params).slice(0, 2000),
            ),
            args: params,
            source: "acp.jsonrpc",
            method: METHOD,
            rawPayload: params,
          }),
        );
        return yield* Deferred.await(decision);
      }).pipe(Effect.ensuring(Effect.sync(() => deps.pendingApprovals.delete(requestId))));
      yield* deps.offerRuntimeEvent(
        makeAcpRequestResolvedEvent({
          stamp: yield* deps.makeEventStamp(),
          session: { sessionEpoch: deps.sessionEpoch },
          provider: PROVIDER,
          threadId: deps.threadId,
          turnId,
          requestId: runtimeRequestId,
          permissionRequest,
          decision: resolved,
        }),
      );
      return antigravityPermissionReply(params, resolved);
    });
}
