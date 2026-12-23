import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import type { ModelSelection } from "../orchestration/orchestration.provider";
import type { MaintenanceOperation } from "./maintenance.operation";

const id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const minute = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1439 }));
export const MaintenancePolicy = Schema.Struct({
  checks: Schema.Boolean,
  intervalDays: Schema.Literals([1, 3, 7, 14, 30]),
  startMinute: minute,
  endMinute: minute,
  allowBattery: Schema.Boolean,
  allowMetered: Schema.Boolean,
  /** `draft` prepares a repair thread for the user to send; `auto` lets bigbud send it. */
  failureAction: Schema.Literals(["draft", "auto"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("draft" as const)),
  ),
}).check(
  Schema.makeFilter((p) => p.startMinute !== p.endMinute, {
    identifier: "DistinctMaintenanceWindow",
  }),
);
export type MaintenancePolicy = typeof MaintenancePolicy.Type;
/** One line, so what the form shows is exactly what runs. */
const commandText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2_000),
  Schema.makeFilter((value) => value.trim().length > 0 && !/[\p{Cc}\u2028\u2029]/u.test(value), {
    identifier: "MaintenanceCommandLine",
  }),
);
/** Used only to show the site's own icon. */
const isMaintenanceWebsite = (value: string) => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" && !url.username && !url.password;
};
const website = Schema.String.check(
  Schema.isMaxLength(2_048),
  Schema.makeFilter(isMaintenanceWebsite, { identifier: "MaintenanceWebsite" }),
);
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
  Schema.Struct({ action: Schema.Literal("dismiss"), incidentId: id }),
  /** Approves exactly the change list the user saw; the digest covers all of it. */
  Schema.Struct({ action: Schema.Literal("approve"), operationId: id, digest: id }),
  Schema.Struct({ action: Schema.Literal("cancelOperation"), operationId: id }),
  Schema.Struct({ action: Schema.Literal("ack"), eventId: id }),
  /** The user's own update command, for a listed tool or, without an ID, for a new one. */
  Schema.Struct({
    action: Schema.Literal("saveCommand"),
    revision: Schema.Int,
    installationId: Schema.NullOr(id),
    name: Schema.String.check(Schema.isMaxLength(80)),
    command: commandText,
    program: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
    website: Schema.NullOr(website),
    automatic: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("removeCommand"), installationId: id }),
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
  /** Shown beside Auto-install when an update also restarts a background service. */
  restartsService?: string | null;
  /** Information-only warning that the offered version may not work inside bigbud. */
  compatibilityNote?: string | null;
  /** The update being prepared, approved or installed for this tool. */
  operation?: MaintenanceOperation | null;
  /** The updated service runs, but bigbud could not reconnect. Restarting bigbud is offered. */
  needsAppRestart?: boolean;
  /** Set when bigbud updates this tool with a command the user typed. */
  ownCommand?: MaintenanceOwnCommand | null;
  /** The user may type an update command for this tool. */
  canSetCommand?: boolean;
  /** The user added this tool; it can be removed again. */
  addedByUser?: boolean;
}
export interface MaintenanceOwnCommand {
  command: string;
  /** The user lets it run automatically, even while the tool cannot be found. */
  automatic?: boolean;
  /** Name or path of the program, to read its version. */
  program: string | null;
  website: string | null;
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
  /** The repair thread. It exists only after the user, or automatic mode, sends the prompt. */
  childId: string | null;
  /** Null for incidents created before repair drafts, which can only be dismissed. */
  draft: MaintenanceRepairDraft | null;
}
/** Server-built repair prompt. Every request for one incident returns the same thread ID. */
export interface MaintenanceRepairDraft {
  threadId: string;
  title: string;
  prompt: string;
  /** Null when no provider is ready; the user then chooses one in the composer. */
  modelSelection: ModelSelection | null;
  /** Set when the last-used model was unavailable and another was chosen, or none was. */
  modelNote: string | null;
}
export interface MaintenanceSnapshot {
  revision: number;
  policy: MaintenancePolicy;
  programs: readonly MaintenanceProgram[];
  history: readonly MaintenanceNotice[];
  notifications: readonly MaintenanceNotice[];
  incidents: readonly MaintenanceIncident[];
  warning: string | null;
  /** False where bigbud can't run the user's own commands. */
  canAddTools?: boolean;
  timeZone: string;
}
