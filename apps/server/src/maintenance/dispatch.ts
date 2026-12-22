import * as Effect from "effect/Effect";
import type { DeliveryHandler, DeliveryReconciliation } from "../delivery/dispatcher.ts";
import type { Owner } from "./owner.ts";
import { updateHandler } from "./operations.ts";
import type { RepairOutputs } from "./repairThread/RepairThread.draft.ts";
import { repairThreadHandler, repairThreadJobKind } from "./repairThread/RepairThread.send.ts";
import { operationHandler } from "./update/Operation.ts";

// The profile lock and single-flight dispatcher exclude the old server. An external
// effect can still be outstanding, so only its durable destination can authorize replay.
export function maintenanceHandlers(
  owner: Owner,
  outputs: RepairOutputs,
  assertHeld: () => Promise<void>,
) {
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
      // Tool updates ask the installer's journal, and repair commands carry fixed IDs, so running
      // either again never repeats its effect.
      return { kind: "resume" };
    };
    return guarded;
  }
  return {
    update: guard(updateHandler(owner)),
    operation: guard(operationHandler(owner)),
    [repairThreadJobKind]: guard(repairThreadHandler(owner, outputs)),
  };
}
