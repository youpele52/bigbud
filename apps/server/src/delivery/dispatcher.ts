import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/sql/SqlClient";
import { randomUUID } from "node:crypto";
import type { NativeRequest } from "./native.ts";
import type { Job } from "./store.ts";

const Lease = Schema.Struct({
  owner_generation: Schema.Int,
  token: Schema.String,
  expires_at_ms: Schema.Int,
});
const Decision = Schema.Struct({
  kind: Schema.String,
  job_id: Schema.optional(Schema.String),
  lease: Schema.optional(Lease),
  attempt: Schema.optional(Schema.Int),
  due_at_ms: Schema.optional(Schema.Int),
  receipt_id: Schema.optional(Schema.String),
});
const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    output: Schema.Struct({
      result: Schema.String,
      decisions: Schema.optional(Schema.Array(Decision)),
      decision: Schema.optional(Decision),
    }),
  }),
);
const DEFER_MS = 60_000;
const POLL_MS = 5_000;
/** `polling` waits like `deferred`, but looks again soon because work is already under way. */
export type DeliveryOutcome =
  | "polling"
  | "deferred"
  | "delivered"
  | "transient_failure"
  | "permanent_failure";
export type DeliveryReconciliation =
  | { kind: "resume" }
  | { kind: "applied"; receiptId: string }
  | { kind: "absent"; priorOwnerStopped: boolean }
  | { kind: "uncertain" };
export type DeliveryHandler = ((
  job: Job,
  valid: () => Promise<boolean>,
) => Promise<DeliveryOutcome>) & {
  /** Required before an expired lease can run again. Receipts must name this job's stable operation ID. */
  reconcile?: (job: Job, valid: () => Promise<boolean>) => Promise<DeliveryReconciliation>;
};

export function createDispatcher(
  sql: SqlClient,
  owner: string,
  request: NativeRequest,
  clock = Date.now,
) {
  const holder = randomUUID();
  let stopped = false;
  let pumping = false;
  const run = Effect.runPromise;
  const acquire = async () => {
    const now = clock();
    const [lease] = await run(sql<{
      generation: number;
    }>`INSERT INTO delivery_dispatchers(owner,holder,generation,expires)
     VALUES(${owner},${holder},1,${now + 60_000}) ON CONFLICT(owner) DO UPDATE SET holder=excluded.holder,
     generation=CASE WHEN holder=excluded.holder AND expires>${now} THEN generation ELSE generation+1 END,expires=excluded.expires
     WHERE holder=excluded.holder OR expires<=${now} RETURNING generation`);
    return lease?.generation;
  };
  const release = async () => {
    stopped = true;
    await run(
      sql`UPDATE delivery_dispatchers SET expires=0 WHERE owner=${owner} AND holder=${holder}`,
    );
  };
  async function pump(handlers: Readonly<Record<string, DeliveryHandler>>) {
    const kinds = Object.keys(handlers);
    if (pumping || stopped || !kinds.length) return;
    pumping = true;
    try {
      const waiting = await run(
        sql`SELECT 1 FROM delivery_jobs WHERE owner=${owner} AND kind IN ${sql.in(kinds)} AND ((state='ready' AND due<=${clock()}) OR state='leased') LIMIT 1`,
      );
      if (!waiting.length) return;
      const generation = await acquire();
      if (!generation || stopped) return;
      const now = clock();
      const due = await run(
        sql<Job>`SELECT * FROM delivery_jobs WHERE owner=${owner} AND kind IN ${sql.in(kinds)} AND ((state='ready' AND due<=${now}) OR (state='leased' AND (expires<=${now} OR generation<>${generation}))) ORDER BY due,id LIMIT 32`,
      );
      const jobs = due.filter((job) => Object.hasOwn(handlers, job.kind));
      if (!jobs.length) return;
      const { output } = decode(
        await request({
          version: 1,
          command: {
            operation: "schedule",
            claim_nonce: randomUUID(),
            batch: {
              now_ms: now,
              owner_generation: generation,
              lease_ms: 600_000,
              limit: 1,
              jobs: jobs.map((job) => ({
                job_id: job.id,
                state: { type: job.state },
                due_at_ms: job.due,
                attempt: job.attempt,
                lease: job.lease
                  ? {
                      owner_generation: job.generation,
                      token: job.lease,
                      expires_at_ms: job.expires,
                    }
                  : null,
              })),
            },
          },
        }),
      );
      if (output.result !== "scheduled" || !output.decisions)
        throw new Error("Invalid dispatch reply");
      for (const d of output.decisions) {
        const job = jobs.find((j) => j.id === d.job_id);
        if (!job || stopped) continue;
        const fence = sql`EXISTS(SELECT 1 FROM delivery_dispatchers WHERE owner=${owner} AND holder=${holder} AND generation=${generation} AND expires>${clock()})`;
        if (d.kind === "park") {
          await run(
            sql`UPDATE delivery_jobs SET state='parked' WHERE owner=${owner} AND id=${job.id} AND state=${job.state} AND attempt=${job.attempt} AND ${fence}`,
          );
          continue;
        }
        if (
          d.kind !== "claim" ||
          !d.lease ||
          d.lease.owner_generation !== generation ||
          d.attempt !== job.attempt + 1
        )
          continue;
        const lease = d.lease;
        const claimed =
          await run(sql`UPDATE delivery_jobs SET state='leased',attempt=${d.attempt},generation=${generation},lease=${lease.token},expires=${lease.expires_at_ms}
        WHERE owner=${owner} AND id=${job.id} AND state=${job.state} AND attempt=${job.attempt} AND ${fence} RETURNING id`);
        if (!claimed.length) continue;
        let leaseExpires = lease.expires_at_ms;
        let renewalFailed = false;
        let renewalInFlight: Promise<void> | undefined;
        const valid = async () =>
          !stopped &&
          !renewalFailed &&
          clock() < leaseExpires &&
          (
            await run(
              sql`SELECT 1 FROM delivery_dispatchers WHERE owner=${owner} AND holder=${holder} AND generation=${generation} AND expires>${clock()} AND EXISTS (SELECT 1 FROM delivery_jobs WHERE owner=${owner} AND id=${job.id} AND state='leased' AND lease=${lease.token} AND generation=${generation} AND expires>${clock()})`,
            )
          ).length === 1;
        const handler = handlers[job.kind];
        if (!handler || !(await valid())) return;
        const reclaimed = job.state === "leased";
        let receiptId = job.id;
        let reconciledOutcome: DeliveryOutcome | undefined;
        if (reclaimed) {
          const evidence = handler.reconcile
            ? await handler.reconcile(job, valid)
            : { kind: "missing" as const };
          if (!(await valid())) return;
          const receipt = {
            kind:
              evidence.kind === "absent"
                ? "proven_absent"
                : evidence.kind === "applied"
                  ? "applied"
                  : evidence.kind,
            operation_id: job.id,
            ...(evidence.kind === "applied" ? { receipt_id: evidence.receiptId } : {}),
            ...(evidence.kind === "absent"
              ? {
                  previous_generation: job.generation ?? 0,
                  previous_owner_stopped: evidence.priorOwnerStopped,
                }
              : {}),
          };
          const recoveryResponse = decode(
            await request({
              version: 1,
              command: {
                operation: "reconcile_effect",
                operation_id: job.id,
                previous_generation: job.generation ?? 0,
                receipt,
              },
            }),
          ).output;
          const recovery = recoveryResponse.decision;
          if (recoveryResponse.result !== "reconcile_effect")
            throw new Error("Invalid delivery recovery reply");
          if (recovery?.kind === "complete" && recovery.receipt_id === job.id) {
            receiptId = recovery.receipt_id;
            reconciledOutcome = "delivered";
          } else if (
            !(recovery?.kind === "resume" && evidence.kind === "resume") &&
            !(
              recovery?.kind === "execute" &&
              evidence.kind === "absent" &&
              evidence.priorOwnerStopped
            )
          ) {
            await run(sql`UPDATE delivery_jobs SET state='parked',lease=NULL,expires=NULL,generation=${job.generation}
              WHERE owner=${owner} AND id=${job.id} AND state='leased' AND lease=${lease.token}
                AND generation=${generation} AND expires>${clock()} AND ${fence}`);
            continue;
          }
        }
        const renew = setInterval(() => {
          if (stopped || renewalFailed || renewalInFlight) return;
          const now = clock();
          const dispatcherExpires = now + 60_000;
          const jobExpires = now + 600_000;
          renewalInFlight = run(
            sql.withTransaction(
              Effect.gen(function* () {
                const dispatchers =
                  yield* sql`UPDATE delivery_dispatchers SET expires=${dispatcherExpires}
                  WHERE owner=${owner} AND holder=${holder} AND generation=${generation} AND expires>${now} RETURNING owner`;
                if (!dispatchers.length)
                  return yield* Effect.fail(new Error("Dispatcher lease was lost"));
                const jobs = yield* sql`UPDATE delivery_jobs SET expires=${jobExpires}
                  WHERE owner=${owner} AND id=${job.id} AND lease=${lease.token} AND generation=${generation} AND expires>${now} RETURNING id`;
                if (!jobs.length) return yield* Effect.fail(new Error("Delivery lease was lost"));
              }),
            ),
          )
            .then(() => {
              leaseExpires = jobExpires;
            })
            .catch(() => {
              renewalFailed = true;
            })
            .finally(() => {
              renewalInFlight = undefined;
            });
        }, 20_000);
        let outcome: DeliveryOutcome;
        try {
          outcome = reconciledOutcome ?? (await handler(job, valid));
        } finally {
          clearInterval(renew);
          await renewalInFlight;
        }
        if (!(await valid())) return;
        if (outcome === "deferred" || outcome === "polling") {
          const delay = outcome === "polling" ? POLL_MS : DEFER_MS;
          // Waiting for a window/connection is not a failed delivery attempt.
          await run(
            sql`UPDATE delivery_jobs SET state='ready',due=${clock() + delay},attempt=${job.attempt},lease=NULL,expires=NULL WHERE owner=${owner} AND id=${job.id} AND lease=${lease.token} AND generation=${generation} AND expires>${clock()} AND ${fence}`,
          );
          return;
        }
        const ack = decode(
          await request({
            version: 1,
            command: {
              operation: "acknowledge",
              ack: {
                job_id: job.id,
                expected_lease: { ...lease, expires_at_ms: leaseExpires },
                current_lease: { ...lease, expires_at_ms: leaseExpires },
                owner_generation: generation,
                attempt: d.attempt,
                now_ms: clock(),
                outcome:
                  outcome === "delivered"
                    ? { kind: outcome, receipt_id: receiptId }
                    : outcome === "permanent_failure"
                      ? { kind: outcome, reason: "blocked" }
                      : { kind: outcome, retry_after_ms: null },
              },
            },
          }),
        ).output.decision;
        if (
          !ack ||
          ack.job_id !== job.id ||
          !["retry", "complete", "park"].includes(ack.kind) ||
          (ack.kind === "complete" && ack.receipt_id !== receiptId)
        )
          throw new Error("Invalid delivery acknowledgment");
        const state = ack.kind === "retry" ? "ready" : ack.kind === "park" ? "parked" : "complete";
        await run(
          sql`UPDATE delivery_jobs SET state=${state},due=${ack.due_at_ms ?? clock()},receipt=${state === "complete" ? receiptId : null},lease=NULL WHERE owner=${owner} AND id=${job.id} AND lease=${lease.token} AND generation=${generation} AND expires>${clock()} AND EXISTS(SELECT 1 FROM delivery_dispatchers WHERE owner=${owner} AND holder=${holder} AND generation=${generation} AND expires>${clock()})`,
        );
      }
    } finally {
      pumping = false;
    }
  }
  return { pump, release };
}
