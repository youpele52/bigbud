import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import repair from "../persistence/Migrations/196_Repair.ts";
import retries from "../persistence/Migrations/197_MaintenanceSourceRetries.ts";
import streams from "../persistence/Migrations/198_DeliveryStreams.ts";
import type { Job } from "../delivery/store.ts";
import { maintenanceEvents } from "./events.ts";
import { collectActivations, reportHandler } from "./activation.ts";
import type { Owner } from "./owner.ts";

it.effect("settles a failed managed retry without another incident, model or installer", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* delivery;
    yield* repair;
    yield* retries;
    yield* streams;
    const owner = { sql, events: maintenanceEvents(sql) } as Owner;
    yield* sql`INSERT INTO maintenance_incidents(id,installation,state,title,suggestion,created,evidence,expires) VALUES('failure','copilot','waiting','Failure','Retry',0,'{}',${Date.now() + 60000})`;
    yield* sql`INSERT INTO maintenance_repair_jobs(repair_job_id,incident_id,owner,grant_generation,state,child_thread_id,initial_message_id,create_command_id,turn_id,turn_command_id,safe_summary,evidence_digest,deadline_at) VALUES('failure','failure','local-profile',1,'waiting','child','msg','create','turn','cmd','summary','digest','expired')`;
    yield* sql`INSERT INTO maintenance_copilot_retries(job_id,incident_id,failed) VALUES('retry','failure',1)`;
    yield* Effect.promise(() => collectActivations(owner));
    const [job] = yield* sql<Job>`SELECT * FROM delivery_jobs WHERE kind='report'`;
    for (let i = 0; i < 2; i++)
      assert.equal(
        yield* Effect.promise(() => reportHandler(owner)(job!, async () => true)),
        "delivered",
      );
    assert.deepEqual(yield* sql`SELECT state FROM maintenance_incidents`, [{ state: "blocked" }]);
    assert.deepEqual(yield* sql`SELECT id FROM delivery_events`, [{ id: "result:failure" }]);
  }).pipe(Effect.provide(layerMemory())),
);
