import { it, assert } from "@effect/vitest";
import { vi } from "vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import migrateStreams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { deliveryStore } from "./store.ts";
import { nativeWorker } from "./native.ts";
import { createDispatcher } from "./dispatcher.ts";
import { maintenancePolicy, schedule } from "../maintenance/policy.ts";

// Runs only against the two locally built binaries. No real installer, network or provider.
const available = process.env.BIGBUD_MAINTENANCE_NATIVE_TEST === "1";
it.effect.skipIf(!available)(
  "fences concurrent dispatchers, persists Rust retry timing and validates window decisions",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateStreams;
      const delivery = nativeWorker("bigbud-delivery");
      const maintenance = nativeWorker("bigbud-maintenance");
      const store = deliveryStore(sql, "test");
      let now = 1000;
      const dispatcher = createDispatcher(sql, "test", delivery.request, () => now);
      const other = createDispatcher(sql, "test", delivery.request, () => now);
      try {
        const { policy } = yield* maintenancePolicy(sql).read;
        const [open, closed] = yield* Effect.promise(() =>
          Promise.all([
            schedule(maintenance.request, policy, null, new Date(2026, 10, 5, 2, 1)),
            schedule(maintenance.request, policy, null, new Date(2026, 10, 5, 5, 0)),
          ]),
        );
        assert.isTrue(open.within_window);
        assert.isFalse(closed.within_window);
        for (let i = 0; i < 33; i++)
          yield* store.enqueue(`earlier-${i}`, "unregistered", "{}", now);
        yield* store.enqueue("job", "fixture", "{}", now);
        let count = 0;
        const handlers = {
          fixture: async () => {
            count++;
            return count === 1 ? ("transient_failure" as const) : ("delivered" as const);
          },
        };
        yield* Effect.promise(() => dispatcher.pump(handlers));
        const [job] = yield* sql<{
          state: string;
          due: number;
        }>`SELECT state,due FROM delivery_jobs WHERE id='job'`;
        assert.equal(job?.state, "ready");
        assert.isAbove(job!.due, now);
        now = job!.due;
        yield* Effect.promise(() => other.pump(handlers));
        assert.equal(count, 1);
        yield* Effect.promise(() => dispatcher.pump(handlers));
        assert.equal(count, 2);
        assert.equal(
          (yield* sql<{ state: string }>`SELECT state FROM delivery_jobs WHERE id='job'`)[0]?.state,
          "complete",
        );
        yield* Effect.promise(() => dispatcher.release());
        yield* Effect.promise(() => other.pump(handlers));
        assert.equal(count, 2);
      } finally {
        delivery.close();
        maintenance.close();
      }
    }).pipe(Effect.provide(layerMemory())),
);

it.effect.skipIf(!available)(
  "renews long-running job leases and fences a stale owner before acknowledgment",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateStreams;
      const delivery = nativeWorker("bigbud-delivery");
      let now = 1000;
      let acknowledgments = 0;
      const request = async (input: Record<string, unknown>) => {
        if ((input.command as { operation?: unknown }).operation === "acknowledge")
          acknowledgments++;
        return delivery.request(input);
      };
      const dispatcher = createDispatcher(sql, "long-job", request, () => now);
      let start!: () => void;
      let finish!: (outcome: "delivered") => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      const outcome = new Promise<"delivered">((resolve) => {
        finish = resolve;
      });
      try {
        yield* deliveryStore(sql, "long-job").enqueue("long", "fixture", "{}", now);
        vi.useFakeTimers();
        const pumping = dispatcher.pump({
          fixture: async () => {
            start();
            return outcome;
          },
        });
        yield* Effect.promise(() => started);
        now += 20_000;
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(20_000));
        const [renewed] = yield* sql<{
          expires: number;
        }>`SELECT expires FROM delivery_jobs WHERE owner='long-job'`;
        assert.isAbove(renewed!.expires, 601_000);
        yield* sql`UPDATE delivery_dispatchers SET holder='stale',generation=generation+1 WHERE owner='long-job'`;
        now += 20_000;
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(20_000));
        finish("delivered");
        yield* Effect.promise(() => pumping);
        assert.equal(acknowledgments, 0);
        const [job] = yield* sql<{
          state: string;
          expires: number;
        }>`SELECT state,expires FROM delivery_jobs WHERE owner='long-job'`;
        assert.equal(job?.state, "leased");
        assert.isAbove(job!.expires, now);
      } finally {
        vi.useRealTimers();
        delivery.close();
        yield* Effect.promise(() => dispatcher.release());
      }
    }).pipe(Effect.provide(layerMemory())),
);
