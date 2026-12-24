import { randomInt } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { MaintenancePolicy } from "@bigbud/contracts/server/maintenance.ts";
import type { Owner } from "./owner.ts";
import type { Installation } from "./inventory.ts";
import { resolveCivilTarget } from "./policy.ts";

const retry = Schema.decodeUnknownSync(
  Schema.Struct({
    owner_generation: Schema.Literal(1),
    outcome: Schema.Struct({
      kind: Schema.Literal("retry"),
      data: Schema.Struct({
        should_retry: Schema.Boolean,
        retry_at_unix_seconds: Schema.NullOr(Schema.Int),
      }),
    }),
  }),
);
export async function retryAt(owner: Owner, policy: MaintenancePolicy, attempt: number, now: Date) {
  const response = await owner.request({
    protocol_version: 1,
    owner_generation: 1,
    action: "retry",
    input: {
      now_unix_seconds: Math.floor(now.getTime() / 1000),
      attempts_completed: attempt,
      transient_failure_before_effect: true,
      jitter_seconds: randomInt(16),
      window_start_minute: policy.startMinute,
      window_end_minute: policy.endMinute,
      utc_offset_minutes: -now.getTimezoneOffset(),
    },
  });
  const data = retry(response).outcome.data;
  if (!data.should_retry || data.retry_at_unix_seconds === null) return null;
  const at = resolveCivilTarget(data.retry_at_unix_seconds, now.getTimezoneOffset());
  return Math.max(now.getTime() + 60000, at * 1000);
}

// Read-only lookups have their own budget. A failed check must never advance last successful check.
export function sourceChecks(owner: Owner, clock = Date.now) {
  const { sql } = owner;
  const run = Effect.runPromise;
  const pending = async (row: Installation) => {
    const [entry] = await run(
      sql<{
        attempt: number;
        due: number;
      }>`SELECT attempt,due FROM maintenance_source_retries WHERE installation=${row.program.id} AND evidence=${row.evidence}`,
    );
    return entry;
  };
  const clear = (row: Installation) =>
    run(sql`DELETE FROM maintenance_source_retries WHERE installation=${row.program.id}`);
  const postpone = async (row: Installation, policy: MaintenancePolicy, transient: boolean) => {
    const previous = await pending(row);
    const now = new Date(clock());
    const attempt = previous && previous.attempt < 3 ? previous.attempt + 1 : 1;
    const at = transient ? await retryAt(owner, policy, attempt, now) : null;
    const due = at ?? now.setDate(now.getDate() + policy.intervalDays);
    await run(
      sql`INSERT INTO maintenance_source_retries(installation,evidence,attempt,due) VALUES(${row.program.id},${row.evidence},${at === null ? 3 : attempt},${due}) ON CONFLICT(installation) DO UPDATE SET evidence=excluded.evidence,attempt=excluded.attempt,due=excluded.due`,
    );
    return due;
  };
  return { pending, clear, postpone };
}
