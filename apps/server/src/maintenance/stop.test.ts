import { it, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maintenanceStop } from "@bigbud/shared/maintenance.stop";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import repair from "../persistence/Migrations/196_Repair.ts";
import { maintenanceEvents } from "./events.ts";
import { revokeMaintenanceWrites } from "./stop.ts";

it("latches a stop even after its marker disappears", async () => {
  const dir = await mkdtemp(join(tmpdir(), "maintenance-stop-"));
  try {
    const stopped = maintenanceStop(dir, "0");
    assert.isTrue(maintenanceStop(dir, "1")());
    assert.isFalse(stopped());
    const marker = join(dir, "maintenance.stop");
    await writeFile(marker, "");
    assert.isTrue(stopped());
    await rm(marker);
    assert.isTrue(stopped());
    assert.isFalse(maintenanceStop(dir, "0")());
    await mkdir(marker);
    assert.isTrue(maintenanceStop(dir, "0")());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it.effect("stops new writes without losing reconciliation or report delivery", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* delivery;
    yield* repair;
    const events = maintenanceEvents(sql);
    for (const id of ["waiting", "started", "report"])
      yield* events.store.enqueue(id, id === "report" ? "report" : "update", "{}", 0);
    yield* sql`INSERT INTO maintenance_receipts(id,phase,updated) VALUES('started','started',0)`;
    yield* revokeMaintenanceWrites(sql);
    yield* revokeMaintenanceWrites(sql);
    assert.deepEqual(yield* sql`SELECT id,state FROM delivery_jobs ORDER BY id`, [
      { id: "report", state: "ready" },
      { id: "started", state: "ready" },
      { id: "waiting", state: "parked" },
    ]);
  }).pipe(Effect.provide(layerMemory())),
);
