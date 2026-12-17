import { matchesMaintenanceSummary } from "@bigbud/shared/maintenance.result";
import { CommandId, ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { deliveryStore } from "../../delivery/store.ts";
import { maintenanceOwner } from "../events.ts";
import type { ClaimedRepairJob, MaintenanceRepairVerification } from "./Repair.types.ts";
import { stableRepairId } from "./Repair.validation.ts";

export interface MaintenanceReportIntent {
  readonly kind: "repair-report";
  readonly incidentId: string;
  readonly resultId: string;
  readonly threadId: string;
  readonly childId: string;
  readonly outcome: MaintenanceRepairVerification["outcome"];
  readonly causeCode: string;
  readonly actionCode: string;
  readonly receiptIds: readonly string[];
  readonly summary: string;
  readonly verificationOnly: boolean;
  readonly createdAt: string;
  readonly commandId: string;
}

export const repairReportJobId = (incidentId: string) =>
  `repair-report:${stableRepairId("report-job", incidentId)}`;

export const makeReportIntent = (input: {
  readonly job: ClaimedRepairJob;
  readonly verification: MaintenanceRepairVerification;
  readonly receiptIds: readonly string[];
  readonly actionCode: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly verificationOnly?: boolean;
}): MaintenanceReportIntent => {
  const { job, verification } = input;
  const resultId = `repair-result-${stableRepairId(
    "report",
    `${job.repairJobId}:${verification.outcome}:${input.verificationOnly === true}`,
  )}`;
  return {
    kind: "repair-report",
    incidentId: job.repairJobId,
    resultId,
    threadId: job.originThreadId!,
    childId: job.childId,
    outcome: verification.outcome,
    causeCode: verification.factCodes.includes("owner-changed")
      ? "owner.changed"
      : verification.factCodes.includes("missing-owner")
        ? "owner.unavailable"
        : verification.factCodes.includes("unknown-effect")
          ? "effect.uncertain"
          : "unknown",
    actionCode: input.actionCode,
    receiptIds: input.receiptIds.slice(0, 8),
    summary: input.summary,
    verificationOnly: input.verificationOnly === true,
    createdAt: input.createdAt,
    commandId: `server:maintenance:report:${stableRepairId(
      "report-command",
      `${job.repairJobId}:${resultId}`,
    )}`,
  };
};

const safeCode = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const isMaintenanceReportIntent = (value: unknown): value is MaintenanceReportIntent => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const intent = value as Partial<MaintenanceReportIntent>;
  if (
    Object.keys(value).toSorted().join("\n") !==
      [
        "kind",
        "incidentId",
        "resultId",
        "threadId",
        "childId",
        "outcome",
        "causeCode",
        "actionCode",
        "receiptIds",
        "summary",
        "verificationOnly",
        "createdAt",
        "commandId",
      ]
        .toSorted()
        .join("\n") ||
    intent.kind !== "repair-report" ||
    typeof intent.incidentId !== "string" ||
    intent.incidentId.length === 0 ||
    intent.incidentId.length > 256 ||
    typeof intent.resultId !== "string" ||
    typeof intent.threadId !== "string" ||
    intent.threadId.length === 0 ||
    intent.threadId.length > 256 ||
    typeof intent.childId !== "string" ||
    intent.childId.length === 0 ||
    intent.childId.length > 256 ||
    !["verified-resolved", "waiting-for-activation", "blocked", "unresolved"].includes(
      intent.outcome ?? "",
    ) ||
    (intent.verificationOnly === true && intent.outcome === "waiting-for-activation") ||
    typeof intent.causeCode !== "string" ||
    !safeCode.test(intent.causeCode) ||
    typeof intent.actionCode !== "string" ||
    !safeCode.test(intent.actionCode) ||
    !Array.isArray(intent.receiptIds) ||
    intent.receiptIds.length > 8 ||
    !intent.receiptIds.every((id) => typeof id === "string" && safeCode.test(id)) ||
    typeof intent.summary !== "string" ||
    !matchesMaintenanceSummary(intent.outcome, intent.actionCode, intent.summary) ||
    typeof intent.verificationOnly !== "boolean" ||
    typeof intent.createdAt !== "string" ||
    !Number.isFinite(Date.parse(intent.createdAt)) ||
    typeof intent.commandId !== "string"
  )
    return false;
  const resultId = `repair-result-${stableRepairId(
    "report",
    `${intent.incidentId}:${intent.outcome}:${intent.verificationOnly}`,
  )}`;
  return (
    intent.resultId === resultId &&
    intent.commandId ===
      `server:maintenance:report:${stableRepairId("report-command", `${intent.incidentId}:${resultId}`)}`
  );
};

export const persistReportIntent = (
  sql: Parameters<typeof deliveryStore>[0],
  intent: MaintenanceReportIntent,
) =>
  deliveryStore(sql, maintenanceOwner).enqueue(
    repairReportJobId(intent.incidentId),
    "report",
    JSON.stringify(intent),
    Date.now(),
  );

export const reportCommandId = (intent: MaintenanceReportIntent) =>
  CommandId.makeUnsafe(intent.commandId);

export const reportThreadId = (intent: MaintenanceReportIntent) =>
  ThreadId.makeUnsafe(intent.threadId);
