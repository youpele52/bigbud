import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/sql/SqlClient";
import { MaintenancePolicy } from "@bigbud/contracts/server/maintenance.ts";
import type { NativeRequest } from "../delivery/native.ts";

const defaults: MaintenancePolicy = {
  checks: true,
  intervalDays: 3,
  startMinute: 120,
  endMinute: 300,
  allowBattery: false,
  allowMetered: false,
  failureAction: "draft",
};
const decode = Schema.decodeUnknownSync(MaintenancePolicy);
// Keep check preferences in the revisioned policy, separate from installer evidence and grants.
const decodeChecks = Schema.decodeUnknownSync(
  Schema.Struct({
    programChecks: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  }),
);
export type Installation = {
  id: string;
  enabled: number;
  checked: number | null;
  skipped: string | null;
  offered: string | null;
  evidence: string;
};
export function maintenancePolicy(sql: SqlClient) {
  const read = sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql<{
        revision: number;
        policy: string;
      }>`SELECT revision,policy FROM maintenance_policy WHERE singleton=1`;
      const stored: unknown = row ? JSON.parse(row.policy) : defaults;
      const items =
        yield* sql<Installation>`SELECT id,enabled,checked,skipped,offered,evidence FROM maintenance_installations`;
      return {
        revision: row?.revision ?? 0,
        policy: decode(stored),
        programChecks: new Map(Object.entries(decodeChecks(stored).programChecks ?? {})),
        items: new Map(items.map((item) => [item.id, item])),
      };
    }),
  );
  const write = (
    revision: number,
    policy: MaintenancePolicy,
    item?: { id: string; enabled: boolean; evidence: string } | { id: string; checks: boolean },
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* sql<{
          policy: string;
        }>`SELECT policy FROM maintenance_policy WHERE singleton=1`;
        const programChecks = {
          ...(row ? decodeChecks(JSON.parse(row.policy)).programChecks : {}),
        };
        if (item && "checks" in item) programChecks[item.id] = item.checks;
        const stored = JSON.stringify({ ...decode(policy), programChecks });
        const changed =
          yield* sql`INSERT INTO maintenance_policy(singleton,revision,policy) SELECT 1,${revision + 1},${stored} WHERE ${revision}=0 OR EXISTS (SELECT 1 FROM maintenance_policy WHERE singleton=1 AND revision=${revision}) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,policy=excluded.policy WHERE revision=${revision} RETURNING revision`;
        if (changed.length !== 1)
          return yield* Effect.fail(new Error("Maintenance settings changed. Refresh and retry."));
        if (item && "evidence" in item)
          yield* sql`INSERT INTO maintenance_installations(id,enabled,evidence) VALUES(${item.id},${Number(item.enabled)},${item.evidence}) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,evidence=excluded.evidence,checked=NULL,skipped=NULL,offered=NULL`;
      }),
    );
  const record = (id: string, evidence: string, checked: number | null, skip?: string) =>
    sql`INSERT INTO maintenance_installations(id,enabled,evidence,checked,skipped) VALUES(${id},${Number(id === "desktop")},${evidence},${checked},${skip ?? null}) ON CONFLICT(id) DO UPDATE SET checked=coalesce(excluded.checked,checked),skipped=coalesce(excluded.skipped,skipped) WHERE evidence=excluded.evidence`;
  const checkedOffer = (
    id: string,
    evidence: string,
    version: string | null,
    previousEvidence?: string,
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        if (previousEvidence && previousEvidence !== evidence)
          yield* sql`UPDATE maintenance_installations SET enabled=0,skipped=NULL,evidence=${evidence} WHERE id=${id} AND evidence=${previousEvidence}`;
        yield* record(id, evidence, Date.now());
        yield* sql`UPDATE maintenance_installations SET offered=${version} WHERE id=${id} AND evidence=${evidence}`;
      }),
    );
  /** The same installation, described in a newer way. */
  const renameEvidence = (id: string, from: string, to: string) =>
    sql`UPDATE maintenance_installations SET evidence=${to} WHERE id=${id} AND evidence=${from}`;
  return { read, write, record, checkedOffer, renameEvidence };
}
export type PolicySnapshot = Effect.Success<ReturnType<typeof maintenancePolicy>["read"]>;
export function checksEnabled(state: PolicySnapshot, id: string) {
  // Previously only opted-in remote agents could open a control connection.
  return (
    state.programChecks?.get(id) ??
    (!id.startsWith("remote:") || state.items.get(id)?.enabled === 1)
  );
}
const Scheduled = Schema.Struct({
  owner_generation: Schema.Literal(1),
  outcome: Schema.Struct({
    kind: Schema.Literal("scheduled"),
    data: Schema.Struct({
      is_due: Schema.Boolean,
      within_window: Schema.Boolean,
      next_due_unix_seconds: Schema.NullOr(Schema.Int),
    }),
  }),
});
export function intervalEnd(checked: number, days: number) {
  const due = new Date(checked);
  due.setDate(due.getDate() + days);
  return due.getTime();
}
export const intervalPending = (checked: number, days: number, now = Date.now()) =>
  now < intervalEnd(checked, days);

// Rust returns a civil target using today's offset. Resolve the actual offset at that target.
export function resolveCivilTarget(
  projected: number,
  currentOffset: number,
  offsetAt = (seconds: number) => new Date(seconds * 1000).getTimezoneOffset(),
) {
  const target = projected - currentOffset * 60;
  const corrected = target + offsetAt(projected) * 60;
  if (corrected === projected || corrected - offsetAt(corrected) * 60 === target) return corrected;
  // A spring-forward gap has no exact match. Use the first real instant after the gap.
  let lo = Math.min(projected, corrected),
    hi = Math.max(projected, corrected);
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid - offsetAt(mid) * 60 < target) lo = mid;
    else hi = mid;
  }
  return hi;
}
export async function schedule(
  request: NativeRequest,
  policy: MaintenancePolicy,
  last: number | null,
  now = new Date(),
): Promise<(typeof Scheduled.Type)["outcome"]["data"]> {
  // Supply civil-time facts from the controlling OS. Rust owns the cadence
  // decision; account for offset changes since the last successful check.
  const previous =
    last === null
      ? null
      : Math.floor(last / 1000) +
        (now.getTimezoneOffset() - new Date(last).getTimezoneOffset()) * 60;
  const result = await request({
    protocol_version: 1,
    owner_generation: 1,
    action: "schedule",
    input: {
      now_unix_seconds: Math.floor(now.getTime() / 1000),
      last_successful_check_unix_seconds: previous,
      interval_days: policy.intervalDays,
      window_start_minute: policy.startMinute,
      window_end_minute: policy.endMinute,
      utc_offset_minutes: -now.getTimezoneOffset(),
    },
  });
  const data = Schema.decodeUnknownSync(Scheduled)(result).outcome.data;
  const projected = data.next_due_unix_seconds;
  if (projected === null || projected <= Math.floor(now.getTime() / 1000)) return data;
  const actual = resolveCivilTarget(projected, now.getTimezoneOffset());
  if (
    actual !== projected &&
    new Date(actual * 1000).getTimezoneOffset() !== now.getTimezoneOffset()
  ) {
    const resolved = await schedule(request, policy, null, new Date(actual * 1000));
    return { ...data, next_due_unix_seconds: resolved.next_due_unix_seconds };
  }
  return { ...data, next_due_unix_seconds: actual };
}
