import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import transfers from "../persistence/Migrations/188_TransferJobs.ts";
import { migrateMaintenance } from "./maintenance.fixture.ts";
import { competingWork } from "./reservation.ts";

it.effect("waits for an installer, but not for an update the user has yet to approve", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* transfers;
    yield* migrateMaintenance;
    yield* sql`INSERT INTO maintenance_operations(id,tool,evidence,state,plan,created,updated,expires)
      VALUES('one','codex','e','needs_approval','{}',0,0,0)`;
    assert.isEmpty(yield* competingWork(sql));
    for (const state of ["refreshing", "installing", "verifying", "restarting_service"]) {
      yield* sql`UPDATE maintenance_operations SET state=${state}`;
      assert.isNotEmpty(yield* competingWork(sql), state);
    }
    yield* sql`UPDATE maintenance_operations SET state='done'`;
    assert.isEmpty(yield* competingWork(sql));
  }).pipe(Effect.provide(layerMemory())),
);
