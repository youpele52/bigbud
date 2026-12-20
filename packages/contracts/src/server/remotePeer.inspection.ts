import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "../core/baseSchemas";
import { RemoteBackendAuthorityId } from "./remoteBackendHandshake";
import { PeerDispatchId, PeerGrantId, PeerWorkspaceRoot } from "./remotePeer";

// A distinct, strict payload. In particular this is never a PeerDelegateRequest:
// an older relay/worker cannot interpret an inspection as a provider prompt.
// Do not accept model prose, excerpts, paths or model-chosen identifiers as findings.
export const PeerReviewFocus = Schema.Literals(["error-handling", "correctness", "test-coverage"]);
export type PeerReviewFocus = typeof PeerReviewFocus.Type;
export const PeerReviewFile = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(
    /^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}\/){0,15}[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}$/,
  ),
);
export const PeerReviewFinding = Schema.Literals([
  "boundary-condition",
  "stale-state",
  "missing-validation",
  "missing-assertion",
  "untested-failure",
  "untested-boundary",
  "empty-catch",
  "unhandled-rejection",
  "unchecked-response",
  "unhandled-parse",
  "no-obvious-issue",
  "needs-context",
]);
export type PeerReviewFinding = typeof PeerReviewFinding.Type;
const envelope = {
  protocol: Schema.Literals([
    "scoped-size-v1",
    "scoped-error-review-v1",
    "scoped-correctness-v1",
    "scoped-test-coverage-v1",
  ]),
  dispatchId: PeerDispatchId,
  workerAuthorityId: RemoteBackendAuthorityId,
};
export const PeerInspectionRequest = Schema.Struct({
  ...envelope,
  grantId: PeerGrantId,
  phase: Schema.Literals(["prepare", "pickup", "consume", "cancel", "ack"]),
  coordinatorThreadId: ThreadId,
  project: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  workspaceRoot: PeerWorkspaceRoot,
  leaf: PeerReviewFile,
  issuedAt: Schema.Int.check(Schema.isGreaterThan(0)),
  ticket: Schema.optional(PeerDispatchId),
  resultId: Schema.optional(PeerDispatchId),
});
export type PeerInspectionRequest = typeof PeerInspectionRequest.Type;
export const PeerInspectionReply = Schema.Struct({
  ...envelope,
  state: Schema.Literals([
    "prepared",
    "claimed",
    "result",
    "cancelled",
    "acknowledged",
    "uncertain",
  ]),
  ticket: PeerDispatchId,
  resultId: Schema.optional(PeerDispatchId),
  finding: Schema.optional(PeerReviewFinding),
  bytes: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(65536)),
  ),
});
export type PeerInspectionReply = typeof PeerInspectionReply.Type;
