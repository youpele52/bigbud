import { incidentArchive } from "./incidentArchive.ts";
import type { MaintenanceEvidenceBridge } from "./evidence.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import type {
  MaintenanceNotice,
  MaintenanceIncident,
} from "@bigbud/contracts/server/maintenance.ts";
import { deliveryStore, type Subscription } from "../delivery/store.ts";

export const maintenanceOwner = "local-profile";
const topic = "maintenance.outcomes";
export function maintenanceEvents(sql: SqlClient, bridge?: MaintenanceEvidenceBridge) {
  const archive = bridge ? incidentArchive(bridge) : null;
  const store = deliveryStore(sql, maintenanceOwner);
  let sub: Subscription | undefined;
  const prepare = async (notice: MaintenanceNotice, evidence?: Record<string, unknown>) => {
    const manifest =
      notice.type === "error" && archive
        ? await archive.save(notice, evidence ?? {}).catch(() => null)
        : null;
    return commit(notice, manifest);
  };
  const publish = (notice: MaintenanceNotice, evidence?: Record<string, unknown>) =>
    Effect.flatten(Effect.promise(() => prepare(notice, evidence)));
  const commit = (notice: MaintenanceNotice, manifest: string | null) =>
    sql.withTransaction(
      Effect.gen(function* () {
        // Only structured operational facts, never error strings, paths or model text.
        const id = notice.id;
        const existing =
          yield* sql`SELECT 1 FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic} AND id=${id}`;
        if (existing.length) return;
        yield* store.publish(topic, id, JSON.stringify(notice), notice.timestamp);
        if (notice.type === "error") {
          yield* sql`INSERT OR IGNORE INTO maintenance_incidents(id,installation,state,title,suggestion,created,evidence,expires)
    VALUES(${id},${notice.installationId},'new',${notice.title},'Let bigbud find the problem and fix it in the background.',${notice.timestamp},${manifest},${notice.timestamp + 30 * 86400000})`;
        }
      }),
    );
  const consume = Effect.fn("maintenance.consume")(function* () {
    sub ??= yield* store.subscribe(topic, "desktop-notices");
    const current = sub;
    const page = yield* store.replay(current);
    // These are non-reconstructible notices. Never advance through a missing receipt via snapshot.
    if (page.kind === "gap") return false;
    for (const row of page.entries) {
      const event = JSON.parse(row.payload) as MaintenanceNotice;
      yield* store.accept(
        current,
        row,
        sql`INSERT OR IGNORE INTO maintenance_notifications(id,payload,created) VALUES(${row.id},${row.payload},${event.timestamp})`,
      );
    }
    return true;
  });
  const snapshot = Effect.fn("maintenance.history")(function* () {
    const history = yield* sql<{
      payload: string;
    }>`SELECT payload FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic} ORDER BY position DESC LIMIT 100`;
    const notifications = yield* sql<{
      payload: string;
    }>`SELECT payload FROM maintenance_notifications WHERE seen=0 ORDER BY created,rowid LIMIT 20`;
    const incidents =
      yield* sql<MaintenanceIncident>`SELECT id,installation AS installationId,title,suggestion,state,detail,child AS childId FROM maintenance_incidents WHERE state NOT IN ('dismissed','cancelled','resolved') ORDER BY CASE state WHEN 'presented' THEN 0 WHEN 'new' THEN 1 ELSE 2 END,created LIMIT 50`;
    const parse = ({ payload }: { payload: string }) => JSON.parse(payload) as MaintenanceNotice;
    return { history: history.map(parse), notifications: notifications.map(parse), incidents };
  });
  let nextPurge = Date.now() + 3600000;
  const clean = Effect.fn("maintenance.clean")(function* (now: number) {
    if (archive) {
      const closed = yield* sql<{
        id: string;
      }>`SELECT id FROM maintenance_incidents WHERE (state IN ('dismissed','cancelled','resolved') OR (state='blocked' AND child IS NOT NULL)) AND evidence IS NOT NULL ORDER BY created LIMIT 8`;
      for (const row of closed) {
        if (yield* Effect.promise(() => archive.close(row.id).catch(() => false)))
          yield* sql`UPDATE maintenance_incidents SET evidence=NULL WHERE id=${row.id} AND state IN ('dismissed','cancelled','resolved','blocked')`;
      }
      if (now >= nextPurge) {
        yield* Effect.promise(() => archive.purge().catch(() => null));
        nextPurge = now + 3600000;
      }
    }
    yield* prune(now);
  });
  const prune = (now: number) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM maintenance_notifications WHERE seen=1 AND created<${now - 86400000}`;
        yield* sql`UPDATE maintenance_incidents SET evidence=NULL,state=CASE WHEN state IN ('new','presented','repairing','waiting') AND NOT EXISTS (SELECT 1 FROM maintenance_repair_jobs j WHERE j.incident_id=maintenance_incidents.id AND j.report_id IS NOT NULL) THEN 'blocked' ELSE state END,detail='This repair request expired.' WHERE expires<=${now} AND (evidence IS NOT NULL OR state IN ('new','presented','repairing','waiting'))`;
        yield* sql`DELETE FROM maintenance_incidents WHERE state IN ('cancelled','resolved','dismissed') AND (expires<${now} OR id IN (SELECT id FROM maintenance_incidents WHERE state IN ('cancelled','resolved','dismissed') ORDER BY created DESC LIMIT -1 OFFSET 100))`;
        yield* sql`DELETE FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic} AND position<=(SELECT min(position) FROM delivery_cursors WHERE owner=${maintenanceOwner} AND topic=${topic}) AND position<=(SELECT max(position)-100 FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic}) AND created<${now - 30 * 86400000}`;
      }),
    );
  return { archive, prepare, publish, consume, snapshot, clean, store };
}
