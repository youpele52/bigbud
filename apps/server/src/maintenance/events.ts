import { incidentArchive } from "./incidentArchive.ts";
import type { MaintenanceEvidenceBridge } from "./evidence.ts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { MaintenanceNotice } from "@bigbud/contracts/server/maintenance.ts";
import { fingerprint } from "./inventory.ts";
import type { RepairFacts } from "./repairThread/RepairThread.store.ts";
import { operationStore } from "./update/Operation.store.ts";
import { deliveryStore, type Subscription } from "../delivery/store.ts";

export const maintenanceOwner = "local-profile";
const topic = "maintenance.outcomes";
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 160) : null);
/** What the user and a repair prompt may read later, never output or paths. */
const factsOf = (evidence: Record<string, unknown>): RepairFacts => ({
  version: text(evidence.version),
  installed: text(evidence.installed),
  installer: text(evidence.installer),
  stage: text(evidence.phase),
  code: text(evidence.code),
});

export function maintenanceEvents(
  sql: SqlClient,
  bridge?: MaintenanceEvidenceBridge,
  /** Lets the native worker delete its private copy of the output once an incident closes. */
  onClosed: (id: string) => Promise<unknown> = async () => undefined,
) {
  const archive = bridge ? incidentArchive(bridge) : null;
  const store = deliveryStore(sql, maintenanceOwner);
  let sub: Subscription | undefined;
  const prepare = async (notice: MaintenanceNotice, evidence: Record<string, unknown> = {}) => {
    const manifest =
      notice.type === "error" && archive
        ? await archive.save(notice, evidence).catch(() => null)
        : null;
    return commit(notice, manifest, factsOf(evidence));
  };
  const publish = (notice: MaintenanceNotice, evidence?: Record<string, unknown>) =>
    Effect.flatten(Effect.promise(() => prepare(notice, evidence)));
  const commit = (notice: MaintenanceNotice, manifest: string | null, facts: RepairFacts) =>
    sql.withTransaction(
      Effect.gen(function* () {
        // Only structured operational facts, never error strings, paths or model text.
        const id = notice.id;
        const existing =
          yield* sql`SELECT 1 FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic} AND id=${id}`;
        if (existing.length) return;
        yield* store.publish(topic, id, JSON.stringify(notice), notice.timestamp);
        if (notice.type === "error") {
          const key = fingerprint(notice.installationId, facts.version, facts.code ?? facts.stage);
          yield* sql`INSERT OR IGNORE INTO maintenance_incidents(id,installation,state,title,suggestion,detail,created,evidence,facts,failure_key,expires)
    VALUES(${id},${notice.installationId},'new',${notice.title},'',${notice.description},${notice.timestamp},${manifest},${JSON.stringify(facts)},${key},${notice.timestamp + 30 * 86400000})`;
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
    const parse = ({ payload }: { payload: string }) => JSON.parse(payload) as MaintenanceNotice;
    return { history: history.map(parse), notifications: notifications.map(parse) };
  });
  let nextPurge = Date.now() + 3600000;
  const clean = Effect.fn("maintenance.clean")(function* (now: number) {
    const closed = yield* sql<{ id: string; evidence: string | null }>`
      SELECT id,evidence FROM maintenance_incidents
      WHERE state IN ('dismissed','cancelled','resolved')
        AND (evidence IS NOT NULL OR facts IS NOT NULL) ORDER BY created LIMIT 8`;
    for (const { id, evidence } of closed) {
      if (archive && evidence !== null) {
        if (!(yield* Effect.promise(() => archive.close(id).catch(() => false)))) continue;
      }
      if (
        !(yield* Effect.promise(() =>
          onClosed(id).then(
            () => true,
            () => false,
          ),
        ))
      )
        continue;
      yield* sql`UPDATE maintenance_incidents SET evidence=NULL,facts=NULL
        WHERE id=${id} AND state IN ('dismissed','cancelled','resolved')`;
    }
    if (archive && now >= nextPurge) {
      yield* Effect.promise(() => archive.purge().catch(() => null));
      nextPurge = now + 3600000;
    }
    yield* prune(now);
  });
  const prune = (now: number) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM maintenance_notifications WHERE seen=1 AND created<${now - 86400000}`;
        // An expired incident stays open without its output until it is fixed or dismissed.
        yield* sql`UPDATE maintenance_incidents SET evidence=NULL WHERE expires<=${now} AND evidence IS NOT NULL`;
        // Automatic sends are kept: their failure key is what prevents a second one.
        yield* sql`DELETE FROM maintenance_incidents WHERE state IN ('cancelled','resolved','dismissed') AND coalesce(repair_mode,'draft')<>'auto' AND (expires<${now} OR id IN (SELECT id FROM maintenance_incidents WHERE state IN ('cancelled','resolved','dismissed') ORDER BY created DESC LIMIT -1 OFFSET 100))`;
        yield* operationStore(sql).prune(now);
        yield* sql`DELETE FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic} AND position<=(SELECT min(position) FROM delivery_cursors WHERE owner=${maintenanceOwner} AND topic=${topic}) AND position<=(SELECT max(position)-100 FROM delivery_events WHERE owner=${maintenanceOwner} AND topic=${topic}) AND created<${now - 30 * 86400000}`;
      }),
    );
  return { archive, prepare, publish, consume, snapshot, clean, store };
}
