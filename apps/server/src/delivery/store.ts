import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import { createHash } from "node:crypto";

export class DeliveryConflict extends Error {}
export class DeliveryCapacity extends Error {}
const validKey = (value: string) => value.length > 0 && Buffer.byteLength(value) <= 256;
export type Job = {
  id: string;
  kind: string;
  payload: string;
  state: string;
  due: number;
  attempt: number;
  lease: string | null;
  generation: number | null;
  expires: number | null;
};
export type Entry = { id: string; position: number; payload: string };
export type Subscription = { topic: string; consumer: string; generation: number };
const requireState = (ok: unknown) =>
  ok ? Effect.void : Effect.fail(new DeliveryConflict("Stale or conflicting delivery request"));
const fits = (value: string) => value.length > 0 && Buffer.byteLength(value) <= 65536;

/** Methods use the caller's SQL service. Appends inside a domain transaction join
 * that transaction; do not runPromise until outside the domain transition. */
export function deliveryStore(sql: SqlClient, owner: string) {
  const enqueue = Effect.fn("delivery.enqueue")(function* (
    id: string,
    kind: string,
    payload: string,
    due: number,
  ) {
    yield* requireState(fits(payload) && validKey(id) && validKey(kind) && validKey(owner));
    const digest = createHash("sha256")
      .update(JSON.stringify([kind, payload]))
      .digest("hex");
    yield* sql`INSERT INTO delivery_jobs (owner,id,kind,payload,digest,state,due)
      SELECT ${owner},${id},${kind},${payload},${digest},'ready',${due}
      WHERE NOT EXISTS (SELECT 1 FROM delivery_jobs WHERE owner=${owner} AND state IN ('ready','leased','parked') LIMIT 1 OFFSET 4095)
      ON CONFLICT(owner,id) DO NOTHING`;
    const [row] = yield* sql<{
      digest: string;
    }>`SELECT digest FROM delivery_jobs WHERE owner=${owner} AND id=${id}`;
    if (!row) return yield* Effect.fail(new DeliveryCapacity("Pending work limit reached"));
    yield* requireState(row.digest === digest);
  });
  const publish = Effect.fn("delivery.publish")(function* (
    topic: string,
    id: string,
    payload: string,
    now: number,
  ) {
    yield* requireState(fits(payload) && validKey(id) && validKey(topic) && validKey(owner));
    yield* sql`INSERT INTO delivery_events(owner,topic,position,id,payload,created)
      SELECT ${owner},${topic},coalesce(max(position),0)+1,${id},${payload},${now}
      FROM delivery_events WHERE owner=${owner} AND topic=${topic}
      HAVING NOT EXISTS (SELECT 1 FROM delivery_events WHERE owner=${owner} LIMIT 1 OFFSET 16383) ON CONFLICT(owner,topic,id) DO NOTHING`;
    const [row] =
      yield* sql<Entry>`SELECT position,id,payload FROM delivery_events WHERE owner=${owner} AND topic=${topic} AND id=${id}`;
    if (!row) return yield* Effect.fail(new DeliveryCapacity("Event retention limit reached"));
    if (row.payload !== payload)
      return yield* Effect.fail(new DeliveryConflict("Event identity conflict"));
    return row.position;
  });
  const subscribe = Effect.fn("delivery.subscribe")(function* (topic: string, consumer: string) {
    yield* requireState(validKey(topic) && validKey(consumer) && validKey(owner));
    const [cursor] = yield* sql<{
      generation: number;
    }>`INSERT INTO delivery_cursors(owner,topic,consumer,generation)
      VALUES (${owner},${topic},${consumer},1) ON CONFLICT(owner,topic,consumer)
      DO UPDATE SET generation=generation+1,offered=position RETURNING generation`;
    if (!cursor) return yield* Effect.fail(new DeliveryConflict());
    return { topic, consumer, generation: cursor.generation };
  });
  const resume = (sub: Subscription) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
        }>`SELECT position FROM delivery_cursors WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor) return yield* Effect.fail(new DeliveryConflict());
        const rows =
          yield* sql<Entry>`SELECT id,position,payload FROM delivery_events WHERE owner=${owner} AND topic=${topic} AND position>${cursor.position} ORDER BY position LIMIT 64`;
        if (rows.length && rows[0]?.position !== cursor.position + 1)
          return yield* Effect.fail(new DeliveryConflict("Replay gap: snapshot required"));
        if (!rows.length) return rows;
        const end = rows.at(-1)?.position ?? cursor.position;
        yield* sql`UPDATE delivery_cursors SET offered=max(offered,${end}) WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        return rows;
      }),
    );
  // The destination effect must be transactional or have its own durable receipt.
  const accept = <E>(sub: Subscription, row: Entry, apply: Effect.Effect<unknown, E>) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
          offered: number;
        }>`SELECT position,offered FROM delivery_cursors WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor || row.position > cursor.offered)
          return yield* Effect.fail(new DeliveryConflict());
        const match =
          yield* sql`SELECT 1 FROM delivery_events WHERE owner=${owner} AND topic=${topic} AND position=${row.position} AND id=${row.id} AND payload=${row.payload}`;
        yield* requireState(match.length === 1);
        if (row.position <= cursor.position) return false;
        const inserted =
          yield* sql`INSERT OR IGNORE INTO delivery_inbox(owner,topic,consumer,position,item) VALUES(${owner},${topic},${consumer},${row.position},${row.id}) RETURNING item`;
        if (!inserted.length) return false;
        yield* apply;
        const received = yield* sql<{
          position: number;
        }>`SELECT position FROM delivery_inbox WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position>${cursor.position} ORDER BY position LIMIT 64`;
        let next = cursor.position;
        for (const entry of received) {
          if (entry.position !== next + 1) break;
          next++;
        }
        if (next !== cursor.position) {
          const changed =
            yield* sql`UPDATE delivery_cursors SET position=${next} WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation} AND position=${cursor.position} RETURNING position`;
          yield* requireState(changed.length === 1);
          yield* sql`DELETE FROM delivery_inbox WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position<=${next}`;
        }
        return true;
      }),
    );
  return { enqueue, publish, subscribe, resume, accept };
}
