import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { layerMemory } from "../persistence/NodeSqliteClient.ts";
import transfers from "../persistence/Migrations/188_TransferJobs.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import repair from "../persistence/Migrations/196_Repair.ts";
import { competingWork } from "./reservation.ts";

it.effect("excludes only the live brokered retry, never another repair or a revoked grant", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* transfers;
    yield* delivery;
    yield* repair;
    const until = Date.now() + 60000;
    const operation = "repair:one";
    yield* sql`INSERT INTO maintenance_incidents(id,installation,state,title,suggestion,created,expires) VALUES('one','gh','repairing','failed','check',0,${until})`;
    yield* sql`INSERT INTO delivery_jobs(owner,id,kind,payload,digest,state,due,lease,expires) VALUES('local-profile',${operation},'repair','{}','digest','leased',0,'token',${until})`;
    assert.isNotEmpty(yield* competingWork(sql, operation));
    yield* sql`INSERT INTO maintenance_repair_jobs(repair_job_id,incident_id,owner,grant_generation,state,initial_message_id,create_command_id,turn_id,turn_command_id,safe_summary,evidence_digest,deadline_at,retry_count) VALUES('one','one','local-profile',1,'running','message','command','turn','start','repair','digest',${new Date(until).toISOString()},1)`;
    assert.isNotEmpty(yield* competingWork(sql, operation));
    yield* sql`INSERT INTO maintenance_repair_actions(repair_job_id,action_id,action_kind,expected_revision,state,intent_at) VALUES('one','action','retry_original_transaction',0,'dispatching','now')`;
    assert.isEmpty(yield* competingWork(sql, operation));
    assert.isNotEmpty(yield* competingWork(sql));
    assert.isNotEmpty(yield* competingWork(sql, "repair:other"));
    yield* sql`UPDATE maintenance_repair_jobs SET grant_generation=2`;
    assert.isNotEmpty(yield* competingWork(sql, operation));
  }).pipe(Effect.provide(layerMemory())),
);
