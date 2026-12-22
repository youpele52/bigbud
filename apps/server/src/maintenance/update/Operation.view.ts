import type { MaintenanceOperation } from "@bigbud/contracts/server/maintenance.operation.ts";
import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";
import { canCancel } from "./Operation.ts";
import { RECONNECT_LIMIT_MS } from "./Operation.service.ts";
import type { Operation } from "./Operation.store.ts";

const SLOW_MS = 10 * 60 * 1000;
const STALLED_MS = 60 * 60 * 1000;

function view(operation: Operation, now: number): MaintenanceOperation {
  const installing =
    operation.state === "installing" && operation.stepStarted !== null
      ? now - operation.stepStarted
      : 0;
  return {
    id: operation.id,
    state: operation.state,
    version: operation.version,
    changes: operation.changes,
    services: operation.services,
    servicesShared: operation.servicesShared,
    keepsOldCopy: operation.keepsOld,
    digest: operation.state === "needs_approval" ? operation.digest : null,
    waitingFor: operation.waiting,
    idleUnconfirmed: operation.state === "needs_approval" && operation.plan.unconfirmedUse === true,
    holds: operation.held ?? [],
    slow: installing > SLOW_MS,
    stalled: installing > STALLED_MS,
    canCancel: canCancel(operation),
    approvalExpires: operation.approvalExpires,
  };
}

/** Adds the update in progress to its row. */
export function withOperation(
  program: MaintenanceProgram,
  active: ReadonlyArray<Operation>,
  now = Date.now(),
): MaintenanceProgram {
  const operation = active.find((candidate) => candidate.tool === program.id);
  if (!operation) return { ...program, operation: null };
  return {
    ...program,
    canUpdate: false,
    operation: view(operation, now),
    needsAppRestart:
      operation.state === "reconnecting" &&
      now - (operation.stepStarted ?? now) > RECONNECT_LIMIT_MS,
  };
}
