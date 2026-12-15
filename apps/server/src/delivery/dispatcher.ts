import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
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
  job_id: Schema.String,
  lease: Schema.optional(Lease),
  attempt: Schema.optional(Schema.Int),
  due_at_ms: Schema.optional(Schema.Int),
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
export type DeliveryOutcome = "deferred" | "delivered" | "transient_failure" | "permanent_failure";
export type DeliveryHandler = (job: Job, valid: () => Promise<boolean>) => Promise<DeliveryOutcome>;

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
        // A reclaimed effect is never automatically repeated. The handler must
        // reconcile its stable operation id with the destination first.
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
          outcome = await handler(job, valid);
        } finally {
          clearInterval(renew);
          await renewalInFlight;
        }
        if (!(await valid())) return;
        if (outcome === "deferred") {
          // Waiting for a window/connection is not a failed delivery attempt.
          await run(
            sql`UPDATE delivery_jobs SET state='ready',due=${clock() + 60_000},attempt=${job.attempt},lease=NULL,expires=NULL WHERE owner=${owner} AND id=${job.id} AND lease=${lease.token} AND generation=${generation} AND expires>${clock()} AND ${fence}`,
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
                    ? { kind: outcome, receipt_id: job.id }
                    : outcome === "permanent_failure"
                      ? { kind: outcome, reason: "blocked" }
                      : { kind: outcome, retry_after_ms: null },
              },
            },
          }),
        ).output.decision;
        if (!ack || ack.job_id !== job.id || !["retry", "complete", "park"].includes(ack.kind))
          throw new Error("Invalid delivery acknowledgment");
        const state = ack.kind === "retry" ? "ready" : ack.kind === "park" ? "parked" : "complete";
        await run(
          sql`UPDATE delivery_jobs SET state=${state},due=${ack.due_at_ms ?? clock()},receipt=${state === "complete" ? job.id : null},lease=NULL WHERE owner=${owner} AND id=${job.id} AND lease=${lease.token} AND generation=${generation} AND expires>${clock()} AND EXISTS(SELECT 1 FROM delivery_dispatchers WHERE owner=${owner} AND holder=${holder} AND generation=${generation} AND expires>${clock()})`,
        );
      }
    } finally {
      pumping = false;
    }
  }
  return { pump, release };
}
