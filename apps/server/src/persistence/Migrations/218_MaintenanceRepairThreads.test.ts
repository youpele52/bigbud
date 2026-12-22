import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import Migration0195 from "./195_MaintenanceDelivery.ts";
import Migration0196 from "./196_Repair.ts";
import Migration0218 from "./218_MaintenanceRepairThreads.ts";

it.effect("parks old repair jobs and returns unfinished repairs to the user", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0195;
    yield* Migration0196;
    for (const [id, kind, state] of [
      ["repair:a", "repair", "ready"],
      ["report:b", "report", "leased"],
      ["update", "update", "ready"],
      ["old", "repair", "complete"],
    ])
      yield* sql`INSERT INTO delivery_jobs(owner,id,kind,payload,digest,state,due)
        VALUES('local-profile',${id!},${kind!},'{}','d',${state!},0)`;
    for (const [id, state] of [
      ["a", "repairing"],
      ["b", "waiting"],
      ["c", "resolved"],
    ])
      yield* sql`INSERT INTO maintenance_incidents(id,installation,state,title,suggestion,child,created,expires)
        VALUES(${id!},'gh',${state!},'t','s','child',0,1)`;
    yield* Migration0218;
    const jobs = yield* sql<{
      id: string;
      state: string;
    }>`SELECT id,state FROM delivery_jobs ORDER BY id`;
    assert.deepEqual(
      jobs.map(({ id, state }) => [id, state]),
      [
        ["old", "complete"],
        ["repair:a", "parked"],
        ["report:b", "parked"],
        ["update", "ready"],
      ],
    );
    const incidents = yield* sql<{ id: string; state: string; child: string | null }>`
      SELECT id,state,child FROM maintenance_incidents ORDER BY id`;
    assert.deepEqual(
      incidents.map(({ state, child }) => [state, child]),
      [
        ["blocked", null],
        ["blocked", null],
        ["resolved", "child"],
      ],
    );
    yield* sql`UPDATE maintenance_incidents SET failure_key='same'`;
    yield* sql`UPDATE maintenance_incidents SET repair_mode='auto' WHERE id='a'`;
    const again = yield* Effect.exit(
      sql`UPDATE maintenance_incidents SET repair_mode='auto' WHERE id='b'`,
    );
    assert.equal(again._tag, "Failure");
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
