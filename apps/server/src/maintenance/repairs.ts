import * as Effect from "effect/Effect";
import type { MaintenanceInput } from "@bigbud/contracts/server/maintenance.ts";
import type { DeliveryHandler } from "../delivery/dispatcher.ts";
import type { Owner } from "./owner.ts";
import { claimRepair } from "./repair/Repair.claim.ts";
import { startMaintenanceRepair } from "./repair/Repair.ts";
import { repairCallbacks } from "./repairs.callbacks.ts";
import { repairReportJobId } from "./repair/Repair.report.intent.ts";

type Choice = Extract<MaintenanceInput, { incidentId: string }>;
const writesStopped = (owner: Owner) => owner.writesStopped?.() === true;

const blockFailedRepair = (owner: Owner, id: string) =>
  owner.sql.withTransaction(
    Effect.gen(function* () {
      const report = yield* owner.sql`
        SELECT 1 FROM delivery_jobs
        WHERE owner='local-profile' AND id=${repairReportJobId(id)}
      `;
      if (report.length > 0) return;
      yield* owner.sql`
        UPDATE maintenance_repair_jobs SET state='blocked', grant_generation=grant_generation+1
        WHERE incident_id=${id} AND state IN ('running','claimed','creating')
          AND EXISTS (SELECT 1 FROM maintenance_incidents WHERE id=${id} AND state='repairing')
      `;
      yield* owner.sql`
        UPDATE maintenance_incidents SET state='blocked',
          detail='Repair could not continue safely. Check the original installation.'
        WHERE id=${id} AND state='repairing'
      `;
    }),
  );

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
          const [committed] =
            yield* sql`SELECT 1 FROM maintenance_repair_jobs WHERE incident_id=${id} AND report_id IS NOT NULL`;
          if (committed) return;
          yield* sql`UPDATE maintenance_incidents SET state='cancelled' WHERE id=${id} AND state IN ('repairing','waiting')`;
          yield* sql`UPDATE maintenance_repair_jobs SET state='blocked',grant_generation=grant_generation+1 WHERE incident_id=${id} AND state IN ('running','claimed','creating','waiting')`;
          return;
        }
        if (input.action !== "resolve" && input.action !== "resolveWithModel") return;
        const selection = input.action === "resolveWithModel" ? input.modelSelection : undefined;
        const [claimed] = yield* sql<{
          origin: string | null;
        }>`UPDATE maintenance_incidents SET state='repairing',detail=NULL WHERE id=${id} AND expires>${Date.now()} AND
          (state='presented' OR (${Number(!!selection)}=1 AND state='blocked' AND child IS NULL AND EXISTS(
           SELECT 1 FROM maintenance_repair_jobs j WHERE j.incident_id=${id} AND j.state='blocked' AND j.model_selection_json IS NULL
           AND j.grant_generation=1 AND j.decision_count=0 AND j.action_count=0 AND j.started_at IS NULL))) RETURNING origin`;
        if (!claimed) return;
        const unavailable =
          yield* sql`UPDATE maintenance_incidents SET state='blocked',detail='Private diagnostics are unavailable. Check your system keyring.' WHERE id=${id} AND evidence IS NULL RETURNING id`;
        if (unavailable.length) return;
        yield* claimRepair(sql, id, claimed.origin, selection);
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
    if (job.id !== `repair:${id}`) return "permanent_failure";
    if (!(await valid())) return "deferred";
    const [record] = await Effect.runPromise(
      sql<{ state: string; jobState: string; reportId: string | null }>`
        SELECT incident.state, job.state AS "jobState", job.report_id AS "reportId"
        FROM maintenance_incidents incident
        LEFT JOIN maintenance_repair_jobs job ON job.incident_id=incident.id
        WHERE incident.id=${id}
      `,
    );
    if (record?.state !== "repairing") {
      if (record && ["resolved", "waiting", "blocked"].includes(record.state)) {
        await Effect.runPromise(
          owner.events.publish({
            id: record.state === "waiting" ? `waiting:${id}` : `result:${id}`,
            installationId: "repair",
            type:
              record.state === "resolved"
                ? "success"
                : record.state === "waiting"
                  ? "info"
                  : "warning",
            timestamp: Date.now(),
            title:
              record.state === "resolved"
                ? "Repair verified"
                : record.state === "waiting"
                  ? "Repair awaiting activation"
                  : "Repair needs attention",
            description: "See Maintenance for details.",
          }),
        );
      }
      return "delivered";
    }
    if (record.reportId) return "delivered";
    // During the server stop switch, only an already-running repair may reconcile
    // its durable effect read-only. Never create a child or dispatch a new model turn.
    if (writesStopped(owner) && record.jobState !== "running") return "deferred";
    const action = startMaintenanceRepair({
      repairJobId: id,
      sql,
      orchestrationEngine,
      providerService,
      serverSettings,
      callbacks: repairCallbacks(owner, id, valid),
      validateModelDispatch: () =>
        Effect.tryPromise({
          try: async () => {
            if (!(await valid()) || writesStopped(owner))
              throw new Error("Repair authority was revoked before model dispatch.");
          },
          catch: () => new Error("Repair authority could not be verified."),
        }),
    });
    const result = await Effect.runPromise(action.pipe(Effect.timeout("9 minutes"))).catch(
      () => null,
    );
    if (!result || result.state === "blocked") {
      await Effect.runPromise(blockFailedRepair(owner, id));
    }
    const [final] = await Effect.runPromise(
      sql<{ state: string }>`SELECT state FROM maintenance_incidents WHERE id=${id}`,
    );
    const resolved = final?.state === "resolved";
    const waiting = final?.state === "waiting";
    if (final?.state !== "repairing")
      await Effect.runPromise(
        owner.events.publish({
          id: waiting ? `waiting:${id}` : `result:${id}`,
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
