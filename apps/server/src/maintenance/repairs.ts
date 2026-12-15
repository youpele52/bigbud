import * as Effect from "effect/Effect";
import type { MaintenanceInput } from "@bigbud/contracts/server/maintenance.ts";
import type { DeliveryHandler } from "../delivery/dispatcher.ts";
import type { Owner } from "./owner.ts";
import { claimRepair } from "./repair/Repair.claim.ts";
import { startMaintenanceRepair } from "./repair/Repair.ts";
import { repairCallbacks } from "./repairs.callbacks.ts";

type Choice = Extract<MaintenanceInput, { incidentId: string }>;
export function incidentCommand(owner: Pick<Owner, "sql" | "events">, input: Choice) {
  const { sql, events } = owner;
  const id = input.incidentId;
  return Effect.runPromise(
    sql.withTransaction(
      Effect.gen(function* () {
        if (input.action === "present") {
          const origin = input.threadId;
          // A route may be a transient draft. Never create it merely to deliver a result.
          yield* sql`UPDATE maintenance_incidents SET state='presented',origin=(SELECT thread_id FROM projection_threads WHERE thread_id=${origin} AND deleted_at IS NULL) WHERE id=${id} AND state='new'`;
          return;
        }
        if (input.action === "dismiss") {
          yield* sql`UPDATE maintenance_incidents SET state='dismissed' WHERE id=${id} AND state IN ('presented','new','blocked')`;
          return;
        }
        if (input.action === "stop") {
          yield* sql`UPDATE maintenance_incidents SET state='cancelled' WHERE id=${id} AND state IN ('repairing','waiting')`;
          yield* sql`UPDATE maintenance_repair_jobs SET state='blocked',grant_generation=grant_generation+1 WHERE incident_id=${id} AND state IN ('running','claimed','creating','waiting')`;
          return;
        }
        if (input.action !== "resolve") return;
        const [claimed] = yield* sql<{
          origin: string | null;
        }>`UPDATE maintenance_incidents SET state='repairing' WHERE id=${id} AND state='presented' AND expires>${Date.now()} RETURNING origin`;
        if (!claimed) return;
        const unavailable =
          yield* sql`UPDATE maintenance_incidents SET state='blocked',detail='Private diagnostics are unavailable. Check your system keyring.' WHERE id=${id} AND evidence IS NULL RETURNING id`;
        if (unavailable.length) return;
        yield* claimRepair(sql, id, claimed.origin);
        const live =
          yield* sql`SELECT 1 FROM maintenance_incidents WHERE id=${id} AND state='repairing'`;
        if (live.length)
          yield* events.store.enqueue(`repair:${id}`, "repair", JSON.stringify({ id }), Date.now());
      }),
    ),
  );
}

export function repairHandler(owner: Owner): DeliveryHandler {
  const { sql, orchestrationEngine, providerService, serverSettings } = owner;
  return async (job, valid) => {
    const { id } = JSON.parse(job.payload) as { id: string };
    if (job.id !== `repair:${id}` || !(await valid())) return "permanent_failure";
    const [record] = await Effect.runPromise(
      sql<{ state: string }>`SELECT state FROM maintenance_incidents WHERE id=${id}`,
    );
    if (record?.state !== "repairing") return "delivered";
    const action = startMaintenanceRepair({
      repairJobId: id,
      sql,
      orchestrationEngine,
      providerService,
      serverSettings,
      callbacks: repairCallbacks(owner, id, valid),
    });
    const result = await Effect.runPromise(action.pipe(Effect.timeout("9 minutes"))).catch(
      () => null,
    );
    if (!result || result.state === "blocked") {
      await Effect.runPromise(
        sql`UPDATE maintenance_incidents SET state='blocked',detail='Repair could not continue safely. Check the original installation.' WHERE id=${id} AND state='repairing'`,
      );
    }
    const [final] = await Effect.runPromise(
      sql<{ state: string }>`SELECT state FROM maintenance_incidents WHERE id=${id}`,
    );
    const resolved = final?.state === "resolved";
    const waiting = final?.state === "waiting";
    if (final?.state !== "repairing")
      await Effect.runPromise(
        owner.events.publish({
          id: `result:${id}`,
          installationId: "repair",
          type: resolved ? "success" : waiting ? "info" : "warning",
          timestamp: Date.now(),
          title: resolved
            ? "Repair verified"
            : waiting
              ? "Repair awaiting activation"
              : "Repair needs attention",
          description: "See Maintenance for details.",
        }),
      );
    return "delivered";
  };
}
