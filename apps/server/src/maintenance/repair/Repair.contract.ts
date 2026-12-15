export type RepairToolName =
  | "read_incident"
  | "probe_original_owner"
  | "reconcile_receipt"
  | "quarantine_owned_partial"
  | "refresh_trusted_metadata"
  | "retry_original_transaction"
  | "verify_health";

export const TOOLS = new Set<RepairToolName>([
  "read_incident",
  "probe_original_owner",
  "reconcile_receipt",
  "quarantine_owned_partial",
  "refresh_trusted_metadata",
  "retry_original_transaction",
  "verify_health",
]);
export const CAUSES = new Set([
  "archive.truncated",
  "metadata.stale",
  "owner.changed",
  "receipt.uncertain",
  "source.unavailable",
  "trust.rejected",
  "unknown",
]);
export const ACTIONS = new Set([
  "partial.quarantined",
  "metadata.refreshed",
  "transaction.retried",
  "already.healthy",
  "none",
  "unknown",
]);
export const NEXT_STEPS = new Set([
  "wait.activation",
  "review.installation",
  "contact.support",
  "none",
]);

// Keep the SDK envelope simple; the broker validates the closed discriminated
// union and the per-action argument set before looking up any capability.
export const decisionSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    kind: { type: "string", enum: ["tool", "finish"] },
    tool: { type: "string", enum: [...TOOLS] },
    args: {
      type: "object",
      additionalProperties: false,
      properties: { receiptId: { type: "string" }, cursor: { type: "string" } },
    },
    outcome: {
      type: "string",
      enum: ["verified-resolved", "waiting-for-activation", "blocked", "unresolved"],
    },
    causeCode: { type: "string", enum: [...CAUSES] },
    actionCode: { type: "string", enum: [...ACTIONS] },
    nextStepCode: { type: "string", enum: [...NEXT_STEPS] },
  },
  required: ["kind"],
} as const;
