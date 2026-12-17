import * as Effect from "effect/Effect";
import type { DeliveryHandler, DeliveryReconciliation } from "../delivery/dispatcher.ts";
import type { Owner } from "./owner.ts";
import { maintenanceOwner } from "./events.ts";
import { updateHandler } from "./operations.ts";
import { repairHandler } from "./repairs.ts";
import { reportHandler } from "./activation.ts";
import { repairReportJobId } from "./repair/Repair.report.intent.ts";

// The profile lock and single-flight dispatcher exclude the old server. An external
// effect can still be outstanding, so only its durable destination can authorize replay.
export function maintenanceHandlers(owner: Owner, assertHeld: () => Promise<void>) {
  const update = updateHandler(owner);
  const repair = repairHandler(owner);
  const report = reportHandler(owner);
  function guard(handler: DeliveryHandler): DeliveryHandler {
    const check = async (valid: () => Promise<boolean>) => {
      await assertHeld();
      return valid();
    };
    const guarded: DeliveryHandler = async (job, valid) => {
      if (!(await check(valid))) return "deferred";
      return handler(job, () => check(valid));
    };
    guarded.reconcile = async (job, valid): Promise<DeliveryReconciliation> => {
      if (!job.generation || !(await check(valid))) return { kind: "uncertain" };
      const { sql } = owner;
      const applied = { kind: "applied" as const, receiptId: job.id };
      if (job.kind === "update") {
        const [receipt] = await Effect.runPromise(
          sql<{ phase: string }>`SELECT phase FROM maintenance_receipts WHERE id=${job.id}`,
        );
        if (!receipt || ["retry-1", "retry-2"].includes(receipt.phase))
          return { kind: "absent", priorOwnerStopped: true };
        if (["started", "probing-1", "probing-2"].includes(receipt.phase))
          return { kind: "resume" };
        return [
          "verified",
          "staged",
          "current",
          "failed",
          "offline",
          "uncertain",
          "cancelled",
          "rejected",
        ].includes(receipt.phase)
          ? applied
          : { kind: "uncertain" };
      }
      if (job.kind === "repair") {
        const id = job.id.slice("repair:".length);
        const [row] = await Effect.runPromise(
          sql<{
            state: string;
            reported: number;
          }>`SELECT j.state,EXISTS(SELECT 1 FROM delivery_jobs WHERE owner=${maintenanceOwner} AND id=${repairReportJobId(id)}) AS reported FROM maintenance_repair_jobs j WHERE j.owner=${maintenanceOwner} AND j.incident_id=${id}`,
        );
        if (!row) return { kind: "uncertain" };
        if (row.reported || ["resolved", "blocked", "waiting"].includes(row.state)) return applied;
        if (row.state === "claimed") return { kind: "absent", priorOwnerStopped: true };
        if (row.state === "running" || row.state === "creating") return { kind: "resume" };
      }
      // Reports only append via an idempotent command and a transactional receipt.
      return job.kind === "report" ? { kind: "resume" } : { kind: "uncertain" };
    };
    return guarded;
  }
  return { update: guard(update), repair: guard(repair), report: guard(report) };
}
