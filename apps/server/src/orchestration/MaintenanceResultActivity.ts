import { createHash } from "node:crypto";
import { EventId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { OrchestrationThreadActivity } from "@bigbud/contracts/orchestration/orchestration.thread.ts";

export type MaintenanceResultOutcome =
  | "verified-resolved"
  | "waiting-for-activation"
  | "blocked"
  | "unresolved";

export interface MaintenanceResultPayload {
  readonly incidentId: string;
  readonly resultId: string;
  readonly outcome: MaintenanceResultOutcome;
  readonly causeCode: string;
  readonly actionCode: string;
  readonly receiptIds: readonly string[];
  readonly summary: string;
  readonly childId: string;
  readonly verificationOnly: boolean;
  readonly digest: string;
}

const MAX_RECEIPTS = 8;
const SAFE_CODE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const SAFE_SUMMARIES = new Set([
  "Repair completed and health was verified.",
  "The repair is waiting for activation before it can be verified.",
  "The repair could not continue safely. Review Maintenance for the next step.",
  "The repair outcome could not be verified. Review Maintenance before retrying.",
]);

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function makeMaintenanceResultActivity(input: {
  readonly incidentId: string;
  readonly resultId: string;
  readonly outcome: MaintenanceResultOutcome;
  readonly causeCode: string;
  readonly actionCode: string;
  readonly receiptIds: readonly string[];
  readonly summary: string;
  readonly childId: string;
  readonly verificationOnly?: boolean;
  readonly threadId: ThreadId;
  readonly createdAt: string;
}): OrchestrationThreadActivity {
  if (
    !SAFE_CODE.test(input.causeCode) ||
    !SAFE_CODE.test(input.actionCode) ||
    input.receiptIds.length > MAX_RECEIPTS ||
    input.receiptIds.some((id) => !SAFE_CODE.test(id)) ||
    !SAFE_SUMMARIES.has(input.summary)
  ) {
    throw new Error("Maintenance result contains unapproved display data.");
  }
  const id = EventId.makeUnsafe(`maintenance-result:${input.resultId}`);
  const unsigned = {
    incidentId: input.incidentId,
    resultId: input.resultId,
    outcome: input.outcome,
    causeCode: input.causeCode,
    actionCode: input.actionCode,
    receiptIds: [...input.receiptIds],
    summary: input.summary,
    childId: input.childId,
    verificationOnly: input.verificationOnly === true,
  } as const;
  const contentDigest = digest({
    threadId: input.threadId,
    activityId: id,
    payload: unsigned,
  });
  return {
    id,
    kind: "maintenance.result",
    tone: input.outcome === "verified-resolved" ? "info" : "error",
    summary: input.summary,
    payload: { ...unsigned, digest: contentDigest } satisfies MaintenanceResultPayload,
    turnId: null,
    createdAt: input.createdAt,
  };
}

export function validateMaintenanceResultPayload(input: {
  readonly threadId: string;
  readonly activityId: string;
  readonly payload: unknown;
}): input is typeof input & { readonly payload: MaintenanceResultPayload } {
  if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload))
    return false;
  const payload = input.payload as Partial<MaintenanceResultPayload>;
  const keys = [
    "incidentId",
    "resultId",
    "outcome",
    "causeCode",
    "actionCode",
    "receiptIds",
    "summary",
    "childId",
    "verificationOnly",
    "digest",
  ];
  if (Object.keys(input.payload).toSorted().join("\n") !== keys.toSorted().join("\n")) return false;
  if (
    typeof payload.incidentId !== "string" ||
    typeof payload.resultId !== "string" ||
    typeof payload.childId !== "string" ||
    typeof payload.digest !== "string" ||
    typeof payload.verificationOnly !== "boolean" ||
    !SAFE_CODE.test(payload.causeCode ?? "") ||
    !SAFE_CODE.test(payload.actionCode ?? "") ||
    !SAFE_SUMMARIES.has(payload.summary ?? "") ||
    !Array.isArray(payload.receiptIds) ||
    payload.receiptIds.length > MAX_RECEIPTS ||
    payload.receiptIds.some((item) => typeof item !== "string" || !SAFE_CODE.test(item)) ||
    !["verified-resolved", "waiting-for-activation", "blocked", "unresolved"].includes(
      payload.outcome ?? "",
    ) ||
    (payload.verificationOnly === true && payload.outcome === "waiting-for-activation")
  ) {
    return false;
  }
  const { digest: supplied, ...unsigned } = payload as MaintenanceResultPayload;
  return (
    supplied ===
    digest({
      threadId: input.threadId,
      activityId: input.activityId,
      payload: unsigned,
    })
  );
}

export function repairThreadId(value: string): ThreadId {
  return ThreadId.makeUnsafe(value);
}
