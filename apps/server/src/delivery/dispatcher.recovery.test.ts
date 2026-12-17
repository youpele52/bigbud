import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import migrateStreams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { createDispatcher, type DeliveryHandler } from "./dispatcher.ts";
import { deliveryStore } from "./store.ts";
import type { NativeRequest } from "./native.ts";

function fakeDeliveryWorker(
  now: () => number,
  recovery: "execute" | "complete" | "park",
): NativeRequest {
  return async (input) => {
    const command = input.command as Record<string, unknown>;
    if (command.operation === "schedule") {
      const batch = command.batch as {
        owner_generation: number;
        lease_ms: number;
        jobs: { job_id: string; attempt: number }[];
      };
      return {
        output: {
          result: "scheduled",
          decisions: batch.jobs.map(({ job_id, attempt }) => ({
            kind: "claim",
            job_id,
            attempt: attempt + 1,
            lease: {
              owner_generation: batch.owner_generation,
              token: `claimed:${job_id}`,
              expires_at_ms: now() + batch.lease_ms,
            },
          })),
        },
      };
    }
    if (command.operation === "reconcile_effect") {
      const receipt = command.receipt as { previous_owner_stopped?: boolean };
      const kind = recovery === "execute" && !receipt.previous_owner_stopped ? "park" : recovery;
      return { output: { result: "reconcile_effect", decision: { kind } } };
    }
    if (command.operation === "acknowledge") {
      const ack = command.ack as { job_id: string; outcome: { receipt_id?: string } };
      return {
        output: {
          result: "acknowledged",
          decision: { kind: "complete", job_id: ack.job_id, receipt_id: ack.outcome.receipt_id },
        },
      };
    }
    throw new Error("Unexpected delivery worker command");
  };
}

it.effect("parks an expired effect when its prior owner may still be running", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const now = 100;
    const store = deliveryStore(sql, "missing-receipt");
    yield* store.enqueue("stable-operation", "fixture", "{}", now);
    yield* sql`UPDATE delivery_jobs SET state='leased',attempt=1,lease='old',generation=9,expires=1
      WHERE owner='missing-receipt' AND id='stable-operation'`;
    const dispatcher = createDispatcher(
      sql,
      "missing-receipt",
      fakeDeliveryWorker(() => now, "execute"),
      () => now,
    );
    let effects = 0;
    try {
      const handler: DeliveryHandler = async () => {
        effects++;
        return "delivered";
      };
      handler.reconcile = async (job) => ({
        kind: "absent",
        operationId: job.id,
        priorOwnerStopped: false,
      });
      yield* Effect.promise(() => dispatcher.pump({ fixture: handler }));
      const [job] = yield* sql<{
        state: string;
        attempt: number;
      }>`SELECT state,attempt FROM delivery_jobs
        WHERE owner='missing-receipt' AND id='stable-operation'`;
      assert.deepEqual(job, { state: "parked", attempt: 2 });
      assert.equal(effects, 0);
    } finally {
      yield* Effect.promise(() => dispatcher.release());
    }
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("reexecutes an expired effect only after a same-ID absence receipt", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const now = 100;
    const store = deliveryStore(sql, "proven-absent");
    yield* store.enqueue("stable-operation", "fixture", "{}", now);
    yield* sql`UPDATE delivery_jobs SET state='leased',attempt=1,lease='old',generation=9,expires=1
      WHERE owner='proven-absent' AND id='stable-operation'`;
    const dispatcher = createDispatcher(
      sql,
      "proven-absent",
      fakeDeliveryWorker(() => now, "execute"),
      () => now,
    );
    let effects = 0;
    const handler: DeliveryHandler = async () => {
      effects++;
      return "delivered";
    };
    handler.reconcile = async (job) => ({
      kind: "absent",
      operationId: job.id,
      priorOwnerStopped: true,
    });
    try {
      yield* Effect.promise(() => dispatcher.pump({ fixture: handler }));
      const [job] = yield* sql<{
        state: string;
        receipt: string | null;
      }>`SELECT state,receipt FROM delivery_jobs
        WHERE owner='proven-absent' AND id='stable-operation'`;
      assert.deepEqual(job, { state: "complete", receipt: "stable-operation" });
      assert.equal(effects, 1);
    } finally {
      yield* Effect.promise(() => dispatcher.release());
    }
  }).pipe(Effect.provide(layerMemory())),
);
