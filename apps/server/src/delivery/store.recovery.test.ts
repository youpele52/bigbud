import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import migrate from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import migrateStreams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { DeliveryReplayGap, deliveryStore } from "./store.ts";

it.effect("reports a retained-suffix gap, including an empty suffix", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const store = deliveryStore(sql, "replay");
    const sub = yield* store.subscribe("facts", "history");
    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      VALUES ('replay','facts',3,'third','{}',1)`;
    const page = yield* store.replay(sub);
    assert.deepEqual(page, {
      kind: "gap",
      requestedFrom: 1,
      earliestAvailable: 3,
      epoch: 1,
      highWaterMark: 3,
    });
    const gap = yield* Effect.flip(store.resume(sub));
    assert.isTrue(gap instanceof DeliveryReplayGap);

    yield* sql`DELETE FROM delivery_events WHERE owner='replay' AND topic='facts'`;
    yield* migrateStreams;
    const reconnect = yield* store.subscribe("facts", "new-history");
    const empty = yield* store.replay(reconnect);
    assert.deepEqual(empty, {
      kind: "gap",
      requestedFrom: 1,
      earliestAvailable: 4,
      epoch: 1,
      highWaterMark: 3,
    });
    assert.equal(yield* store.publish("facts", "fourth", "{}", 2), 4);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("seeds stream high-water marks from legacy events and cursors", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      VALUES ('legacy','facts',5,'fifth','{}',1)`;
    yield* sql`INSERT INTO delivery_cursors(owner,topic,consumer,generation,position,offered)
      VALUES ('legacy','facts','old-consumer',1,0,5)`;
    yield* migrateStreams;
    yield* sql`DELETE FROM delivery_events WHERE owner='legacy' AND topic='facts'`;
    yield* migrateStreams;
    const store = deliveryStore(sql, "legacy");
    const sub = yield* store.subscribe("facts", "new-consumer");
    assert.deepEqual(yield* store.replay(sub), {
      kind: "gap",
      requestedFrom: 1,
      earliestAvailable: 6,
      epoch: 1,
      highWaterMark: 5,
    });
    assert.equal(yield* store.publish("facts", "sixth", "{}", 2), 6);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("backpressures a saturated event store without losing duplicate receipts", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const store = deliveryStore(sql, "event-cap");
    yield* sql`WITH RECURSIVE items(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM items WHERE n<16384)
      INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      SELECT 'event-cap','events',n,printf('event-%d',n),'{}',1 FROM items`;
    assert.equal(yield* store.publish("events", "event-1", "{}", 2), 1);
    assert.isTrue(yield* Effect.isFailure(store.publish("events", "event-16385", "{}", 2)));
    assert.equal((yield* sql`SELECT * FROM delivery_events WHERE owner='event-cap'`).length, 16384);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("installs a snapshot with its receipt and cursor in one transaction", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const store = deliveryStore(sql, "snapshot");
    const sub = yield* store.subscribe("facts", "history");
    yield* sql`CREATE TABLE projection(value TEXT NOT NULL)`;
    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      VALUES ('snapshot','facts',4,'fourth','{}',1)`;
    const offer = yield* store.offerSnapshot(sub);
    const installed = yield* store.installSnapshot(
      sub,
      offer,
      "a".repeat(64),
      sql`INSERT INTO projection(value) VALUES('at-watermark-four')`,
    );
    assert.equal(installed.position, 4);
    assert.equal(
      (yield* sql<{
        position: number;
      }>`SELECT position FROM delivery_cursors WHERE owner='snapshot'`)[0]?.position,
      4,
    );
    assert.equal(
      (yield* sql<{
        receipt_id: string;
        digest: string;
        topic: string;
        consumer: string;
        generation: number;
        watermark: number;
      }>`SELECT receipt_id,digest,topic,consumer,generation,watermark FROM delivery_snapshot_receipts
        WHERE owner='snapshot'`)[0]?.receipt_id,
      installed.receipt,
    );
    const [snapshotReceipt] = yield* sql<{
      digest: string;
      topic: string;
      consumer: string;
      generation: number;
      watermark: number;
    }>`SELECT digest,topic,consumer,generation,watermark FROM delivery_snapshot_receipts WHERE owner='snapshot'`;
    assert.deepEqual(snapshotReceipt, {
      digest: "a".repeat(64),
      topic: "facts",
      consumer: "history",
      generation: sub.generation,
      watermark: 4,
    });
    assert.equal(
      yield* store
        .installSnapshot(
          sub,
          offer,
          "a".repeat(64),
          sql`INSERT INTO projection(value) VALUES('must-not-repeat')`,
        )
        .pipe(Effect.map((result) => result.receipt)),
      installed.receipt,
    );
    assert.isTrue(
      yield* Effect.isFailure(
        store.installSnapshot(sub, { ...offer, topic: "other" }, "a".repeat(64), Effect.void),
      ),
    );
    const projectionRows = yield* sql<{ value: string }>`SELECT value FROM projection`;
    assert.deepEqual(
      projectionRows.map(({ value }) => value),
      ["at-watermark-four"],
    );
    assert.deepEqual(yield* store.resume(sub), []);

    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      VALUES ('snapshot','facts',5,'fifth','{}',2)`;
    const next = yield* store.resume(sub);
    assert.equal(next[0]?.position, 5);
  }).pipe(Effect.provide(layerMemory())),
);

it.effect("rolls back snapshot receipt and cursor if projection installation fails", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrate;
    yield* migrateStreams;
    const store = deliveryStore(sql, "snapshot-rollback");
    const sub = yield* store.subscribe("facts", "history");
    yield* sql`CREATE TABLE projection(value TEXT NOT NULL)`;
    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      VALUES ('snapshot-rollback','facts',2,'second','{}',1)`;
    const offer = yield* store.offerSnapshot(sub);
    yield* Effect.exit(
      store.installSnapshot(
        sub,
        offer,
        "b".repeat(64),
        Effect.gen(function* () {
          yield* sql`INSERT INTO projection(value) VALUES('temporary')`;
          return yield* Effect.fail("projection failure");
        }),
      ),
    );
    assert.equal((yield* sql`SELECT * FROM projection`).length, 0);
    assert.equal(
      (yield* sql`SELECT * FROM delivery_snapshot_receipts WHERE owner='snapshot-rollback'`).length,
      0,
    );
    assert.equal(
      (yield* sql<{
        position: number;
      }>`SELECT position FROM delivery_cursors WHERE owner='snapshot-rollback'`)[0]?.position,
      0,
    );
  }).pipe(Effect.provide(layerMemory())),
);

it.effect(
  "redrives only a parked job after a matching destination proof and preserves attempts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* migrate;
      yield* migrateStreams;
      const store = deliveryStore(sql, "redrive");
      yield* store.enqueue("operation", "report", "{}", 1);
      yield* sql`UPDATE delivery_jobs SET state='parked',attempt=4,generation=4 WHERE owner='redrive' AND id='operation'`;
      const [job] = yield* sql<{
        digest: string;
      }>`SELECT digest FROM delivery_jobs WHERE owner='redrive' AND id='operation'`;
      assert.equal(
        yield* store.redrive(
          "operation",
          job!.digest,
          () =>
            Effect.succeed({
              kind: "absent",
              operationId: "operation",
              previousGeneration: 4,
              priorOwnerStopped: true,
            }),
          10,
        ),
        "redriven",
      );
      const [ready] = yield* sql<{
        state: string;
        attempt: number;
        lease: string | null;
      }>`SELECT state,attempt,lease
      FROM delivery_jobs WHERE owner='redrive' AND id='operation'`;
      assert.deepEqual(ready, { state: "ready", attempt: 4, lease: null });
      yield* sql`UPDATE delivery_jobs SET state='parked' WHERE owner='redrive' AND id='operation'`;
      assert.equal(
        yield* store.redrive(
          "operation",
          job!.digest,
          () =>
            Effect.succeed({ kind: "applied", operationId: "operation", receiptId: "operation" }),
          20,
        ),
        "complete",
      );
      assert.isTrue(
        yield* Effect.isFailure(
          store.redrive(
            "operation",
            job!.digest,
            () =>
              Effect.succeed({
                kind: "absent",
                operationId: "other",
                previousGeneration: 4,
                priorOwnerStopped: true,
              }),
            30,
          ),
        ),
      );
    }).pipe(Effect.provide(layerMemory())),
);
