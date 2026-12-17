import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import repair from "../persistence/Migrations/196_Repair.ts";
import streams from "../persistence/Migrations/198_DeliveryStreams.ts";
import { maintenanceEvents } from "./events.ts";
import { incidentCommand } from "./repairs.ts";

it.effect(
  "keeps unstarted diagnostics for a deliberate isolated model choice and never grants twice",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* delivery;
      yield* repair;
      yield* streams;
      const events = maintenanceEvents(sql, { request: async () => ({ ok: true }) });
      const owner = { sql, events };
      const incidentId = "manual-choice";
      yield* sql`INSERT INTO maintenance_incidents(id,installation,state,title,suggestion,created,evidence,expires) VALUES(${incidentId},'desktop','presented','Failure','Retry',${Date.now()},'{}',${Date.now() + 60000})`;
      yield* Effect.promise(() => incidentCommand(owner, { action: "resolve", incidentId }));
      yield* events.clean(Date.now());
      assert.equal((yield* sql`SELECT * FROM delivery_jobs`).length, 0);
      const choice = {
        action: "resolveWithModel" as const,
        incidentId,
        modelSelection: { provider: "claudeAgent" as const, model: "explicit" },
      };
      yield* Effect.promise(() => incidentCommand(owner, choice));
      yield* Effect.promise(() =>
        incidentCommand(owner, {
          ...choice,
          modelSelection: { ...choice.modelSelection, model: "other" },
        }),
      );
      const [job] = yield* sql<{
        state: string;
        model: string;
        revision: number;
      }>`SELECT state,revision,json_extract(model_selection_json,'$.model') AS model FROM maintenance_repair_jobs`;
      assert.deepEqual(job, { state: "claimed", model: "explicit", revision: 0 });
      assert.equal((yield* sql`SELECT * FROM delivery_jobs WHERE kind='repair'`).length, 1);
      yield* Effect.promise(() => incidentCommand(owner, { action: "stop", incidentId }));
      yield* Effect.promise(() => incidentCommand(owner, choice));
      assert.equal(
        (yield* sql<{ state: string }>`SELECT state FROM maintenance_incidents`)[0]?.state,
        "cancelled",
      );
    }).pipe(Effect.provide(layerMemory())),
);
