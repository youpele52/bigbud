import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/unstable/sql/SqlClient";
import { createHash } from "node:crypto";

export class DeliveryConflict extends Error {}
export class DeliveryCapacity extends Error {}
export class DeliveryReplayGap extends DeliveryConflict {
  constructor(
    readonly requestedFrom: number,
    readonly earliestAvailable: number | null,
    readonly epoch: number,
    readonly highWaterMark: number,
  ) {
    super("Replay gap: an authorized snapshot is required");
  }
}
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
export type ReplayPage =
  | { kind: "entries"; entries: Entry[]; epoch: number; highWaterMark: number }
  | {
      kind: "gap";
      requestedFrom: number;
      earliestAvailable: number | null;
      epoch: number;
      highWaterMark: number;
    };
export type SnapshotOffer = {
  owner: string;
  topic: string;
  consumer: string;
  epoch: number;
  generation: number;
  basePosition: number;
  watermark: number;
  earliestRetained: number | null;
};
export type RedriveProof =
  | {
      kind: "absent";
      operationId: string;
      previousGeneration: number;
      priorOwnerStopped: boolean;
    }
  | { kind: "applied"; operationId: string; receiptId: string }
  | { kind: "uncertain"; operationId: string };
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
      SELECT ${owner},${topic},coalesce((SELECT high_water_mark FROM delivery_streams WHERE owner=${owner} AND topic=${topic}),0)+1,${id},${payload},${now}
      WHERE NOT EXISTS (SELECT 1 FROM delivery_events WHERE owner=${owner} LIMIT 1 OFFSET 16383)
      ON CONFLICT(owner,topic,id) DO NOTHING`;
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
  const replay = (sub: Subscription) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
          offered: number;
        }>`SELECT position,offered FROM delivery_cursors
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor)
          return yield* Effect.fail(new DeliveryConflict("Stale subscription generation"));
        const [bounds] = yield* sql<{
          epoch: number;
          earliestRetained: number;
          highWaterMark: number;
        }>`SELECT epoch,earliest_retained AS earliestRetained,high_water_mark AS highWaterMark
          FROM delivery_streams WHERE owner=${owner} AND topic=${topic}`;
        const epoch = bounds?.epoch ?? 1;
        const highWaterMark = Math.max(bounds?.highWaterMark ?? 0, cursor.offered);
        const earliestAvailable = bounds?.earliestRetained ?? null;
        const requestedFrom = cursor.position + 1;
        if (
          cursor.position < highWaterMark &&
          (earliestAvailable === null || earliestAvailable > requestedFrom)
        )
          return { kind: "gap", requestedFrom, earliestAvailable, epoch, highWaterMark } as const;
        const entries = yield* sql<Entry>`SELECT id,position,payload FROM delivery_events
          WHERE owner=${owner} AND topic=${topic} AND position>${cursor.position} ORDER BY position LIMIT 64`;
        let expected = requestedFrom;
        for (const entry of entries) {
          if (entry.position !== expected)
            return {
              kind: "gap",
              requestedFrom: expected,
              earliestAvailable: entry.position,
              epoch,
              highWaterMark,
            } as const;
          expected++;
        }
        if (cursor.position < highWaterMark && entries.length === 0)
          return {
            kind: "gap",
            requestedFrom,
            earliestAvailable: null,
            epoch,
            highWaterMark,
          } as const;
        const end = entries.at(-1)?.position;
        if (end !== undefined)
          yield* sql`UPDATE delivery_cursors SET offered=max(offered,${end}) WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        return { kind: "entries", entries, epoch, highWaterMark } as const;
      }),
    );
  const resume = Effect.fn("delivery.resume")(function* (sub: Subscription) {
    const page = yield* replay(sub);
    if (page.kind === "gap")
      return yield* Effect.fail(
        new DeliveryReplayGap(
          page.requestedFrom,
          page.earliestAvailable,
          page.epoch,
          page.highWaterMark,
        ),
      );
    return page.entries;
  });
  const offerSnapshot = (sub: Subscription) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
          offered: number;
        }>`SELECT position,offered FROM delivery_cursors
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor)
          return yield* Effect.fail(new DeliveryConflict("Stale subscription generation"));
        const [bounds] = yield* sql<{
          epoch: number;
          earliestRetained: number;
          highWaterMark: number;
        }>`SELECT epoch,earliest_retained AS earliestRetained,high_water_mark AS highWaterMark
          FROM delivery_streams WHERE owner=${owner} AND topic=${topic}`;
        const watermark = Math.max(bounds?.highWaterMark ?? 0, cursor.offered);
        const offered = yield* sql`UPDATE delivery_cursors SET offered=max(offered,${watermark})
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation} AND position=${cursor.position} RETURNING offered`;
        yield* requireState(offered.length === 1);
        return {
          owner,
          topic,
          consumer,
          epoch: bounds?.epoch ?? 1,
          generation,
          basePosition: cursor.position,
          watermark,
          earliestRetained: bounds?.earliestRetained ?? null,
        };
      }),
    );
  /** The projection update, receipt, and cursor move must share this SQL transaction. */
  const installSnapshot = <E>(
    sub: Subscription,
    offer: SnapshotOffer,
    digest: string,
    applyProjection: Effect.Effect<unknown, E>,
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
          offered: number;
        }>`SELECT position,offered FROM delivery_cursors
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor)
          return yield* Effect.fail(new DeliveryConflict("Stale subscription generation"));
        if (
          offer.owner !== owner ||
          offer.topic !== topic ||
          offer.consumer !== consumer ||
          offer.generation !== generation ||
          !/^[a-f0-9]{64}$/.test(digest)
        )
          return yield* Effect.fail(new DeliveryConflict("Snapshot binding is invalid"));
        const receiptId = createHash("sha256")
          .update(
            JSON.stringify([
              owner,
              topic,
              consumer,
              generation,
              offer.epoch,
              offer.watermark,
              digest,
            ]),
          )
          .digest("hex");
        const inserted = yield* sql`INSERT OR IGNORE INTO delivery_snapshot_receipts
          (owner,topic,consumer,generation,epoch,watermark,digest,receipt_id,committed_at)
          VALUES(${owner},${topic},${consumer},${generation},${offer.epoch},${offer.watermark},${digest},${receiptId},${Date.now()})
          RETURNING receipt_id`;
        if (!inserted.length) {
          const [existing] = yield* sql<{
            digest: string;
            receipt_id: string;
          }>`SELECT digest,receipt_id
            FROM delivery_snapshot_receipts WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer}
              AND generation=${generation} AND epoch=${offer.epoch} AND watermark=${offer.watermark}`;
          if (!existing || existing.digest !== digest)
            return yield* Effect.fail(new DeliveryConflict("Snapshot receipt identity conflict"));
          return { receipt: existing.receipt_id, position: offer.watermark };
        }
        const [stream] = yield* sql<{
          epoch: number;
          highWaterMark: number;
        }>`SELECT epoch,high_water_mark AS highWaterMark FROM delivery_streams
          WHERE owner=${owner} AND topic=${topic}`;
        const highWaterMark = Math.max(stream?.highWaterMark ?? 0, cursor.offered);
        if (
          offer.epoch !== (stream?.epoch ?? 1) ||
          offer.basePosition !== cursor.position ||
          offer.watermark < cursor.position ||
          offer.watermark > cursor.offered ||
          offer.watermark > highWaterMark
        )
          return yield* Effect.fail(new DeliveryConflict("Snapshot offer is stale"));
        yield* applyProjection;
        const changed =
          yield* sql`UPDATE delivery_cursors SET position=${offer.watermark},offered=max(offered,${offer.watermark})
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation} AND position=${cursor.position} RETURNING position`;
        yield* requireState(changed.length === 1);
        yield* sql`DELETE FROM delivery_inbox WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position>0 AND position<=${offer.watermark}`;
        return { receipt: receiptId, position: offer.watermark };
      }),
    );
  // Destination effects must be transaction-local SQL, or commit their own durable
  // receipt before returning. Never put an unreceipted external effect in this callback.
  const accept = <E>(sub: Subscription, row: Entry, apply: Effect.Effect<unknown, E>) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { topic, consumer, generation } = sub;
        const [cursor] = yield* sql<{
          position: number;
          offered: number;
        }>`SELECT position,offered FROM delivery_cursors
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation}`;
        if (!cursor || row.position > cursor.offered)
          return yield* Effect.fail(new DeliveryConflict());
        const match =
          yield* sql`SELECT 1 FROM delivery_events WHERE owner=${owner} AND topic=${topic} AND position=${row.position} AND id=${row.id} AND payload=${row.payload}`;
        yield* requireState(match.length === 1);
        if (row.position <= cursor.position) return false;
        const inserted =
          yield* sql`INSERT OR IGNORE INTO delivery_inbox(owner,topic,consumer,position,item)
          VALUES(${owner},${topic},${consumer},${row.position},${row.id}) RETURNING item`;
        if (!inserted.length) {
          const [receipt] = yield* sql<{ item: string }>`SELECT item FROM delivery_inbox
            WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position=${row.position}`;
          yield* requireState(receipt?.item === row.id);
          return false;
        }
        yield* apply;
        const received = yield* sql<{ position: number }>`SELECT position FROM delivery_inbox
          WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position>${cursor.position} ORDER BY position LIMIT 64`;
        let next = cursor.position;
        for (const entry of received) {
          if (entry.position !== next + 1) break;
          next++;
        }
        if (next !== cursor.position) {
          const changed =
            yield* sql`UPDATE delivery_cursors SET position=${next} WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND generation=${generation} AND position=${cursor.position} RETURNING position`;
          yield* requireState(changed.length === 1);
          yield* sql`DELETE FROM delivery_inbox WHERE owner=${owner} AND topic=${topic} AND consumer=${consumer} AND position>0 AND position<=${next}`;
        }
        return true;
      }),
    );
  const redrive = <E>(
    id: string,
    expectedDigest: string,
    verifyDestination: (job: Job) => Effect.Effect<RedriveProof, E>,
    due: number,
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const [job] = yield* sql<
          Job & { digest: string; receipt: string | null }
        >`SELECT * FROM delivery_jobs WHERE owner=${owner} AND id=${id}`;
        if (!job || job.state !== "parked" || job.digest !== expectedDigest)
          return yield* Effect.fail(
            new DeliveryConflict("Only the matching parked job can be redriven"),
          );
        const proof = yield* verifyDestination(job);
        if (
          proof.operationId !== id ||
          proof.kind === "uncertain" ||
          (proof.kind === "absent" &&
            (job.generation === null ||
              proof.previousGeneration !== job.generation ||
              !proof.priorOwnerStopped))
        )
          return yield* Effect.fail(
            new DeliveryConflict("Destination outcome is not safe to redrive"),
          );
        if (proof.kind === "applied") {
          yield* requireState(validKey(proof.receiptId) && proof.receiptId === id);
          const completed =
            yield* sql`UPDATE delivery_jobs SET state='complete',receipt=${proof.receiptId},lease=NULL,expires=NULL,generation=NULL
            WHERE owner=${owner} AND id=${id} AND state='parked' AND digest=${expectedDigest} RETURNING id`;
          yield* requireState(completed.length === 1);
          return "complete" as const;
        }
        if (job.attempt >= 12)
          return yield* Effect.fail(new DeliveryConflict("Attempt budget is exhausted"));
        const changed =
          yield* sql`UPDATE delivery_jobs SET state='ready',due=${due},lease=NULL,expires=NULL,generation=NULL
          WHERE owner=${owner} AND id=${id} AND state='parked' AND digest=${expectedDigest} AND attempt=${job.attempt} RETURNING id`;
        yield* requireState(changed.length === 1);
        return "redriven" as const;
      }),
    );
  return {
    enqueue,
    publish,
    subscribe,
    replay,
    resume,
    offerSnapshot,
    installSnapshot,
    accept,
    redrive,
  };
}
