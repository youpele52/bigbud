import type { ProviderKind } from "@bigbud/contracts";
import type {
  MaintenanceOperationState,
  MaintenancePackageChange,
} from "@bigbud/contracts/server/maintenance.operation.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { ExternalPlan } from "../external.ts";
import type { StepFailure } from "../worker.ts";

/** What was offered and approved; the native journal records what the installer did. */
export interface OperationPlan extends ExternalPlan {
  readonly name: string;
  readonly path: string;
  readonly evidence: string;
  readonly installed: string | null;
  /** The user approved although some use of the tool could not be ruled out. */
  readonly unconfirmedUse?: boolean;
  /** The offer changed after the user last saw it, so approval may not be skipped. */
  readonly mustReview?: boolean;
  /** Set when this only checks whether a repair thread fixed that incident. Nothing is installed. */
  readonly repairOf?: string;
}

export interface Operation {
  readonly id: string;
  readonly tool: string;
  readonly state: MaintenanceOperationState;
  readonly version: string;
  readonly manual: boolean;
  readonly plan: OperationPlan;
  readonly changes: ReadonlyArray<MaintenancePackageChange>;
  readonly services: ReadonlyArray<string>;
  readonly servicesShared: boolean;
  readonly keepsOld: boolean;
  readonly digest: string | null;
  readonly approvedDigest: string | null;
  readonly approvalExpires: number | null;
  readonly cancelRequested: boolean;
  readonly held: ReadonlyArray<ProviderKind> | null;
  readonly waiting: ReadonlyArray<string>;
  readonly attempt: number;
  readonly stepStarted: number | null;
  readonly restore: boolean;
  readonly failure: StepFailure | null;
  readonly created: number;
  readonly updated: number;
  readonly expires: number;
}
export type OperationPatch = Partial<Omit<Operation, "id" | "tool" | "manual" | "created">>;

export const DAY_MS = 24 * 60 * 60 * 1000;
const finished = new Set<MaintenanceOperationState>(["done", "failed", "cancelled", "expired"]);
export const isFinished = (operation: Pick<Operation, "state">) => finished.has(operation.state);

type Row = Record<string, string | number | null>;
const flag = (value: unknown) => value === 1;
const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : null);
const decode = (row: Row): Operation =>
  ({
    id: row.id,
    tool: row.tool,
    state: row.state,
    version: row.version,
    manual: flag(row.manual),
    plan: json(row.plan),
    changes: json(row.changes) ?? [],
    services: json(row.services) ?? [],
    servicesShared: flag(row.services_shared),
    keepsOld: flag(row.keeps_old),
    digest: row.digest,
    approvedDigest: row.approved_digest,
    approvalExpires: row.approval_expires,
    cancelRequested: flag(row.cancel_requested),
    held: json(row.held),
    waiting: json(row.waiting) ?? [],
    attempt: row.attempt,
    stepStarted: row.step_started,
    restore: flag(row.restore),
    failure: json(row.failure),
    created: row.created,
    updated: row.updated,
    expires: row.expires,
  }) as Operation;

/** The opposite of `decode`: one row's columns as they are stored. */
const encode = (value: Operation, updated: number) => ({
  state: value.state,
  version: value.version,
  plan: JSON.stringify(value.plan),
  changes: JSON.stringify(value.changes),
  services: JSON.stringify(value.services),
  services_shared: Number(value.servicesShared),
  keeps_old: Number(value.keepsOld),
  digest: value.digest,
  approved_digest: value.approvedDigest,
  approval_expires: value.approvalExpires,
  cancel_requested: Number(value.cancelRequested),
  held: value.held ? JSON.stringify(value.held) : null,
  waiting: JSON.stringify(value.waiting),
  attempt: value.attempt,
  step_started: value.stepStarted,
  restore: Number(value.restore),
  failure: value.failure ? JSON.stringify(value.failure) : null,
  updated,
  expires: value.expires,
});

export function operationStore(sql: SqlClient) {
  const load = (id: string) =>
    sql<Row>`SELECT * FROM maintenance_operations WHERE id=${id}`.pipe(
      Effect.map(([row]) => (row ? decode(row) : undefined)),
    );
  const active = sql<Row>`SELECT * FROM maintenance_operations
    WHERE state NOT IN ('done','failed','cancelled','expired') ORDER BY created`.pipe(
    Effect.map((rows) => rows.map(decode)),
  );
  /** Newest first; decides whether an automatic update may try a version again. */
  const forVersion = (tool: string, version: string) =>
    sql<Row>`SELECT * FROM maintenance_operations WHERE tool=${tool} AND version=${version}
      ORDER BY created DESC LIMIT 20`.pipe(Effect.map((rows) => rows.map(decode)));
  const insert = (value: Operation) =>
    sql`INSERT INTO maintenance_operations ${sql.insert({
      id: value.id,
      tool: value.tool,
      evidence: value.plan.evidence,
      manual: Number(value.manual),
      created: value.created,
      ...encode(value, value.created),
    })}`;
  /**
   * Moves one operation forward, only from the state it was read in. A cancel or approval that
   * arrived meanwhile wins, and the next run sees it.
   */
  const update = Effect.fn("maintenance.operation.update")(function* (
    current: Operation,
    patch: OperationPatch,
    now = Date.now(),
  ) {
    const next = { ...current, ...patch };
    const values = encode(next, Math.max(now, current.updated + 1));
    const rows = yield* sql<Row>`UPDATE maintenance_operations SET ${sql.update(values)}
      WHERE id=${current.id} AND state=${current.state} AND updated=${current.updated}
      RETURNING *`;
    return rows[0] ? decode(rows[0]) : undefined;
  });
  /** Failure history is short: details of ended updates are dropped after 30 days. */
  const prune = (now: number) =>
    sql<{ id: string }>`DELETE FROM maintenance_operations
      WHERE state IN ('done','failed','cancelled','expired') AND updated<${now - 30 * DAY_MS}
      AND id NOT IN (SELECT id FROM maintenance_incidents
        WHERE state NOT IN ('dismissed','cancelled','resolved')) RETURNING id`;
  return { load, active, forVersion, insert, update, prune };
}
export type OperationStore = ReturnType<typeof operationStore>;
