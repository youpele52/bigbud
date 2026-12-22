import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import migrateOperations from "../persistence/Migrations/217_MaintenanceOperations.ts";
import migrateRepairThreads from "../persistence/Migrations/218_MaintenanceRepairThreads.ts";
import { repairStore } from "../maintenance/repairThread/RepairThread.store.ts";
import migrateRepair from "../persistence/Migrations/196_Repair.ts";
import migrateStreams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { deliveryStore } from "./store.ts";
import { maintenancePolicy } from "../maintenance/policy.ts";
import { maintenanceEvents } from "../maintenance/events.ts";

it.effect("replays per consumer, fences old generations and commits only contiguous receipts", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    yield* migrate;
    yield* migrateStreams;
    const store = deliveryStore(sql, "test");
    const one = yield* store.subscribe("events", "first");
    const two = yield* store.subscribe("events", "second");
    for (const id of ["a", "b", "c"]) yield* store.publish("events", id, id, 1);
    assert.equal(yield* store.publish("events", "a", "a", 2), 1);
    assert.isTrue(yield* Effect.isFailure(store.publish("events", "a", "bad", 2)));
    const entries = yield* store.resume(one);
    assert.equal(entries.length, 3);
    let applied = 0;
    const action = Effect.sync(() => {
      applied++;
    });
    yield* store.accept(one, entries[1]!, action);
    assert.equal((yield* store.resume(one)).length, 3);
    const newer = yield* store.subscribe("events", "first");
    assert.isTrue(yield* Effect.isFailure(store.accept(one, entries[0]!, action)));
    yield* store.resume(newer);
    yield* store.accept(newer, entries[0]!, action);
    assert.equal(yield* store.accept(newer, entries[1]!, action), false);
    assert.equal(applied, 2);
    assert.equal((yield* store.resume(newer)).length, 1);
    assert.equal((yield* store.resume(two)).length, 3);
    assert.equal(
      (yield* deliveryStore(sql, "other").resume(
        yield* deliveryStore(sql, "other").subscribe("events", "first"),
      )).length,
      0,
    );
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "rolls back both intent and domain effect, rejects changed job and stale policy revisions",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateStreams;
      const store = deliveryStore(sql, "test");
      const settings = maintenancePolicy(sql);
      const initial = yield* settings.read;
      assert.equal(initial.policy.intervalDays, 3);
      assert.equal(initial.items.size, 0);
      yield* Effect.exit(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* store.enqueue("id", "task", "one", 1);
            yield* settings.write(0, initial.policy);
            return yield* Effect.fail("rollback");
          }),
        ),
      );
      assert.equal((yield* settings.read).revision, 0);
      assert.equal((yield* sql`SELECT * FROM delivery_jobs`).length, 0);
      yield* store.enqueue("id", "task", "one", 1);
      yield* store.enqueue("id", "task", "one", 2);
      assert.isTrue(yield* Effect.isFailure(store.enqueue("id", "task", "two", 3)));
      yield* settings.write(0, initial.policy, {
        id: "desktop",
        enabled: false,
        evidence: "packaged",
      });
      assert.isTrue(yield* Effect.isFailure(settings.write(0, initial.policy)));
      yield* settings.record("desktop", "packaged", 123);
      assert.equal((yield* settings.read).items.get("desktop")?.enabled, 0);
    }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "recovers terminal failures after disconnect without turning warnings into incidents",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateRepair;
      yield* migrateOperations;
      yield* migrateRepairThreads;
      yield* migrateStreams;
      const api = maintenanceEvents(sql);
      const base = {
        installationId: "desktop",
        timestamp: 1,
        title: "Update",
        description: "Status",
      };
      yield* api.publish({ ...base, id: "a", type: "warning" });
      yield* api.publish({ ...base, id: "b", type: "error" });
      const restarted = maintenanceEvents(sql);
      yield* restarted.consume();
      yield* restarted.consume();
      const data = yield* restarted.snapshot();
      assert.equal(data.notifications.length, 2);
      assert.deepEqual(
        (yield* repairStore(sql).open).map((incident) => incident.id),
        ["b"],
      );
      yield* restarted.clean(32 * 86400000);
      assert.equal((yield* repairStore(sql).open)[0]?.state, "new");
    }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "backpressures a saturated owner without dropping pending jobs or breaking duplicate receipts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateStreams;
      const store = deliveryStore(sql, "full");
      yield* store.enqueue("first", "work", "{}", 0);
      yield* sql`WITH RECURSIVE items(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM items WHERE n<4095) INSERT INTO delivery_jobs (owner,id,kind,payload,digest,state,due) SELECT 'full',n,'work','{}','digest','ready',0 FROM items`;
      yield* store.enqueue("first", "work", "{}", 1);
      assert.isTrue(yield* Effect.isFailure(store.enqueue("next", "work", "{}", 1)));
      yield* deliveryStore(sql, "other").enqueue("next", "work", "{}", 1);
      yield* sql`UPDATE delivery_jobs SET state='complete' WHERE id='first'`;
      yield* store.enqueue("next", "work", "{}", 1);
      assert.isTrue(yield* Effect.isFailure(store.enqueue("x".repeat(257), "work", "{}", 1)));
    }).pipe(Effect.provide(layerMemory())),
);
