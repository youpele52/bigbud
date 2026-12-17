import * as Schema from "effect/Schema";
import { ModelSelection } from "../orchestration/orchestration.provider";

const id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const minute = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1439 }));
export const MaintenancePolicy = Schema.Struct({
  checks: Schema.Boolean,
  intervalDays: Schema.Literals([1, 3, 7, 14, 30]),
  startMinute: minute,
  endMinute: minute,
  allowBattery: Schema.Boolean,
  allowMetered: Schema.Boolean,
}).check(
  Schema.makeFilter((p) => p.startMinute !== p.endMinute, {
    identifier: "DistinctMaintenanceWindow",
  }),
);
export type MaintenancePolicy = typeof MaintenancePolicy.Type;
export const MaintenanceInput = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["snapshot", "check"]) }),
  Schema.Struct({
    action: Schema.Literal("settings"),
    revision: Schema.Int,
    policy: MaintenancePolicy,
  }),
  Schema.Struct({
    action: Schema.Literals(["toggle", "toggleChecks"]),
    revision: Schema.Int,
    installationId: id,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literals(["update", "skip", "retry", "cancel", "checkProgram"]),
    installationId: id,
  }),
  Schema.Struct({ action: Schema.Literal("present"), incidentId: id, threadId: Schema.NullOr(id) }),
  Schema.Struct({ action: Schema.Literals(["dismiss", "resolve", "stop"]), incidentId: id }),
  Schema.Struct({
    action: Schema.Literal("resolveWithModel"),
    incidentId: id,
    modelSelection: ModelSelection,
  }),
  Schema.Struct({ action: Schema.Literal("ack"), eventId: id }),
]);
export type MaintenanceInput = typeof MaintenanceInput.Type;
export interface MaintenanceProgram {
  id: string;
  name: string;
  host: string;
  category: "program" | "managed" | "missing";
  installer: string;
  path: string | null;
  installed: string | null;
  running: string | null;
  available: string | null;
  enabled: boolean;
  canCheck?: boolean;
  checksEnabled?: boolean;
  checkReason?: string;
  canToggle: boolean;
  canUpdate: boolean;
  canCancel: boolean;
  status: string;
  reason: string | null;
  releaseNotes: string | null;
  progress: number | null;
  lastChecked: number | null;
  nextCheck: number | null;
}
export interface MaintenanceNotice {
  id: string;
  installationId: string;
  timestamp: number;
  type: "info" | "success" | "warning" | "error";
  title: string;
  description: string;
}
export interface MaintenanceIncident {
  id: string;
  installationId: string;
  title: string;
  suggestion: string;
  state:
    | "new"
    | "presented"
    | "repairing"
    | "waiting"
    | "blocked"
    | "resolved"
    | "cancelled"
    | "dismissed";
  detail: string | null;
  childId: string | null;
}
export interface MaintenanceSnapshot {
  revision: number;
  policy: MaintenancePolicy;
  programs: readonly MaintenanceProgram[];
  history: readonly MaintenanceNotice[];
  notifications: readonly MaintenanceNotice[];
  incidents: readonly MaintenanceIncident[];
  warning: string | null;
  timeZone: string;
}
