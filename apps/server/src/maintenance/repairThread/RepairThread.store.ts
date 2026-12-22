import { createHash } from "node:crypto";
import type { MaintenanceIncident } from "@bigbud/contracts/server/maintenance.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";

/** What failed, without paths or output; the output is kept in the encrypted evidence store. */
export interface RepairFacts {
  readonly version?: string | null;
  readonly installed?: string | null;
  readonly installer?: string | null;
  readonly stage?: string | null;
  readonly code?: string | null;
}

export interface RepairIncident {
  readonly id: string;
  readonly installationId: string;
  readonly title: string;
  readonly detail: string | null;
  readonly state: MaintenanceIncident["state"];
  readonly childId: string | null;
  readonly threadId: string;
  readonly created: number;
  readonly evidence: string | null;
  readonly facts: RepairFacts;
  readonly failureKey: string | null;
  readonly checkedTurn: string | null;
  readonly sentAt: number | null;
}

/** The same failure always leads to the same thread, whoever asks and however often. */
const threadIdFrom = (seed: string) => {
  const hex = createHash("sha256").update(`maintenance-repair:${seed}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

type Row = Omit<RepairIncident, "threadId" | "facts"> & {
  readonly threadId: string | null;
  readonly facts: string | null;
};
const decode = (row: Row): RepairIncident => ({
  ...row,
  threadId: row.threadId ?? threadIdFrom(row.id),
  facts: row.facts ? (JSON.parse(row.facts) as RepairFacts) : {},
});

export function repairStore(sql: SqlClient) {
  const columns = sql`id,installation AS "installationId",title,detail,state,child AS "childId",
    thread_id AS "threadId",created,evidence,facts,failure_key AS "failureKey",
    checked_turn AS "checkedTurn",sent_at AS "sentAt"`;
  const open = sql<Row>`SELECT ${columns} FROM maintenance_incidents
    WHERE state NOT IN ('dismissed','cancelled','resolved')
    ORDER BY created LIMIT 50`.pipe(Effect.map((rows) => rows.map(decode)));
  const load = (id: string) =>
    sql<Row>`SELECT ${columns} FROM maintenance_incidents WHERE id=${id}`.pipe(
      Effect.map(([row]) => (row ? decode(row) : undefined)),
    );
  const undecided = sql<Row>`SELECT ${columns} FROM maintenance_incidents
    WHERE repair_mode IS NULL AND state IN ('new','presented') AND expires>${Date.now()}
    ORDER BY created LIMIT 20`.pipe(Effect.map((rows) => rows.map(decode)));
  const keepDraft = (id: string) =>
    sql`UPDATE maintenance_incidents SET repair_mode='draft' WHERE id=${id} AND repair_mode IS NULL`;
  /** Binds the thread the prompt was sent to, once it exists. */
  const link = (id: string, threadId: string, now = Date.now()) =>
    sql`UPDATE maintenance_incidents SET state='repairing',child=${threadId},thread_id=${threadId},
      sent_at=coalesce(sent_at,${now}),detail=NULL
      WHERE id=${id} AND child IS NULL AND state NOT IN ('dismissed','cancelled','resolved')`;
  /** The thread was deleted. Its ID can never be used again, so a new draft gets the next one. */
  const unlink = (incident: RepairIncident) =>
    sql`UPDATE maintenance_incidents SET state='blocked',child=NULL,checked_turn=NULL,sent_at=NULL,
      thread_id=${threadIdFrom(incident.threadId)},detail='The repair thread was deleted.'
      WHERE id=${incident.id} AND child IS ${incident.childId}
        AND state NOT IN ('dismissed','cancelled','resolved')`;
  const keepOpen = (id: string, detail: string, checkedTurn: string | null) =>
    sql`UPDATE maintenance_incidents SET state='blocked',detail=${detail},
      checked_turn=coalesce(${checkedTurn},checked_turn)
      WHERE id=${id} AND state NOT IN ('dismissed','cancelled','resolved')`;
  const resolve = (id: string) =>
    sql<{ id: string }>`UPDATE maintenance_incidents SET state='resolved',detail=NULL
      WHERE id=${id} AND state NOT IN ('dismissed','cancelled','resolved') RETURNING id`;
  return { open, load, undecided, keepDraft, link, unlink, keepOpen, resolve };
}
