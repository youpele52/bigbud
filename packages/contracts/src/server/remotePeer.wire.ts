import { PeerReviewFile, PeerReviewFocus } from "./remotePeer.inspection";
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { ProviderKind, ProviderRequestKind } from "../orchestration/orchestration.provider";
import { RemoteBackendAuthorityId, RemoteBackendSha256Fingerprint } from "./remoteBackendHandshake";
import {
  PeerActions,
  PeerDispatchCommandId,
  PeerDispatchId,
  PeerError,
  PeerGrant,
  PeerGrantId,
  PeerPermissionCeiling,
  PeerResultSummary,
  PeerWorkspaceRoot,
} from "./remotePeer";
import { PEER_FOLLOW_MAX_WAIT_MS } from "../constants/remotePeer.constant";

/**
 * P8 worker peer endpoint wire shapes (M6 WP-8B/8C). Schema only; paths, header names and bounds
 * live in `constants/remotePeer.constant.ts` so the forced-command helper stays schema-free.
 */
export const PeerDelegateRequest = Schema.Struct({
  dispatchId: PeerDispatchId,
  /** Coordinator-side origin, recorded for audit; never resolved on the worker. */
  coordinatorThreadId: ThreadId,
  workspaceRoot: PeerWorkspaceRoot,
  provider: ProviderKind,
  /** Provider model slug; the worker's provider default when absent. */
  model: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  /** Narrower than or equal to the grant ceiling; never widened by the worker. */
  permissions: PeerPermissionCeiling,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(32_000)),
});
export type PeerDelegateRequest = typeof PeerDelegateRequest.Type;

export const PeerDispatchRef = Schema.Struct({ dispatchId: PeerDispatchId });
export type PeerDispatchRef = typeof PeerDispatchRef.Type;

export const PeerFollowRequest = Schema.Struct({
  dispatchId: PeerDispatchId,
  waitMs: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(PEER_FOLLOW_MAX_WAIT_MS),
  ),
});
export type PeerFollowRequest = typeof PeerFollowRequest.Type;

/** `waiting` means the child needs an approval or user input on the worker. */
export const PeerChildState = Schema.Literals([
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
]);
export type PeerChildState = typeof PeerChildState.Type;

/**
 * Why a `waiting` child is blocked. Kinds only: never the command, path or question text.
 * Additive within `/api/peer/v1`: workers before this field omit it (their `waiting` state still
 * names the block through `workflowStatus`), and coordinators before it ignore it.
 */
export const PeerChildWaitReason = Schema.Literals(["approval-pending", "user-input-pending"]);
export type PeerChildWaitReason = typeof PeerChildWaitReason.Type;

export const PeerChildWaiting = Schema.Struct({
  reason: PeerChildWaitReason,
  /** The kind of approval the worker's user must answer, when the provider reported one. */
  approvalKind: Schema.optional(ProviderRequestKind),
});
export type PeerChildWaiting = typeof PeerChildWaiting.Type;

export const PeerChildStatus = Schema.Struct({
  dispatchId: PeerDispatchId,
  commandId: PeerDispatchCommandId,
  childThreadId: ThreadId,
  state: PeerChildState,
  /** The worker's workflow label (for example `awaiting_approval`), for display only. */
  workflowStatus: Schema.String.check(Schema.isMaxLength(64)),
  cancelRequested: Schema.Boolean,
  /** Present only while `state` is `waiting` (absent from workers before this field). */
  waiting: Schema.optional(PeerChildWaiting),
  /** Present once the child is terminal. */
  result: Schema.NullOr(PeerResultSummary),
});
export type PeerChildStatus = typeof PeerChildStatus.Type;

export const PeerDelegateResponse = Schema.Struct({
  ...PeerChildStatus.fields,
  /** The dispatch identity was already known; no second child was created. */
  replayed: Schema.Boolean,
});
export type PeerDelegateResponse = typeof PeerDelegateResponse.Type;

export const PeerErrorResponse = Schema.Struct({ error: PeerError });
export type PeerErrorResponse = typeof PeerErrorResponse.Type;

const issueFields = {
  authorityId: RemoteBackendAuthorityId,
  coordinatorAuthorityId: RemoteBackendAuthorityId,
  coordinatorKeyFingerprint: RemoteBackendSha256Fingerprint,
  expiresAt: Schema.String,
};

// A review is a distinct issuance, never an update to an existing grant. Reject
// whitespace aliases instead of trimming a selector into a different project.
export const PeerReviewGrantScope = Schema.Struct({
  reviewFocus: Schema.optionalKey(PeerReviewFocus),
  reviewFile: Schema.optionalKey(PeerReviewFile),
  reviewProjectId: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(512)).pipe(
    Schema.brand("ProjectId"),
  ),
  actions: PeerActions.check(
    Schema.makeFilter((actions) => actions.length === 3 && !actions.includes("follow")),
  ),
  ceiling: Schema.Struct({
    runtimeMode: Schema.Literal("approval-required"),
    providers: Schema.Tuple([Schema.Literal("codex")]),
    workspaceRoots: Schema.Tuple([PeerWorkspaceRoot]),
  }),
});

/** Owner-only grant administration over the authenticated client socket (`bigbud peer`). */
export const PeerGrantOwnerRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("issue"),
    ...issueFields,
    actions: PeerActions,
    ceiling: PeerPermissionCeiling,
  }),
  Schema.Struct({
    action: Schema.Literal("issue-review"),
    ...issueFields,
    ...PeerReviewGrantScope.fields,
  }),
  Schema.Struct({
    action: Schema.Literal("revoke"),
    authorityId: RemoteBackendAuthorityId,
    grantId: PeerGrantId,
  }),
  Schema.Struct({ action: Schema.Literal("list"), authorityId: RemoteBackendAuthorityId }),
]);
export type PeerGrantOwnerRequest = typeof PeerGrantOwnerRequest.Type;

export const PeerGrantOwnerResult = Schema.Struct({
  grants: Schema.Array(PeerGrant).check(Schema.isMaxLength(256)),
});
export type PeerGrantOwnerResult = typeof PeerGrantOwnerResult.Type;

export const PeerGrantOwnerRefusalCode = Schema.Literals([
  "invalid-request",
  "authority-mismatch",
  "exceeds-ceiling",
  "unknown-grant",
  "unavailable",
]);
export type PeerGrantOwnerRefusalCode = typeof PeerGrantOwnerRefusalCode.Type;

export const PeerGrantOwnerRefusal = Schema.Struct({ refused: PeerGrantOwnerRefusalCode });
export type PeerGrantOwnerRefusal = typeof PeerGrantOwnerRefusal.Type;
