import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import Migration0195 from "./195_MaintenanceDelivery.ts";
import Migration0196 from "./196_Repair.ts";

it.effect("creates idempotent repair selection, binding, action, and report tables", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migration0195;
    yield* Migration0196;
    yield* Migration0196;
    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'maintenance_%'
      ORDER BY name
    `;
    assert.include(
      tables.map(({ name }) => name),
      "maintenance_human_model_selections",
    );
    assert.include(
      tables.map(({ name }) => name),
      "maintenance_repair_jobs",
    );
    assert.include(
      tables.map(({ name }) => name),
      "maintenance_repair_actions",
    );
    assert.include(
      tables.map(({ name }) => name),
      "maintenance_report_deliveries",
    );
    const indexes = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'maintenance_%'
    `;
    assert.include(
      indexes.map(({ name }) => name),
      "maintenance_human_model_latest",
    );
    assert.include(
      indexes.map(({ name }) => name),
      "maintenance_repair_state_deadline",
    );
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
