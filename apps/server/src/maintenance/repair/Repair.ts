import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { claimRepair as claimRepairImpl } from "./Repair.claim.ts";
import { loadRepairJob } from "./Repair.persistence.ts";
import { startMaintenanceRepair as startMaintenanceRepairImpl } from "./Repair.start.ts";
import { deliverMaintenanceReport } from "./Repair.report.ts";
import type { StartMaintenanceRepairInput } from "./Repair.types.ts";

export type {
  ClaimedRepairJob,
  MaintenanceRepairCallbacks,
  MaintenanceRepairEvidencePage,
  MaintenanceRepairMetadata,
  MaintenanceRepairProbe,
  MaintenanceRepairReportInput,
  MaintenanceRepairReceipt,
  MaintenanceRepairStartResult,
  MaintenanceRepairVerification,
  RepairActionId,
  RepairEvidenceCursor,
  StartMaintenanceRepairInput,
} from "./Repair.types.ts";

/** Called in the trusted UI-claim transaction after it sets the incident to repairing. */
export const claimRepair = (sql: SqlClient.SqlClient, incidentId: string, origin: string | null) =>
  claimRepairImpl(sql, incidentId, origin);

/** Reconciles and runs the one server-authorized background repair job, never a chat turn. */
export const startMaintenanceRepair = (input: StartMaintenanceRepairInput) =>
  startMaintenanceRepairImpl(input);

/** Read the durable repair binding for trusted status/recovery integration. */
export const getRepairJob = loadRepairJob;

/** Deliver verified result facts without invoking a model or mutating the installation. */
export { deliverMaintenanceReport };
