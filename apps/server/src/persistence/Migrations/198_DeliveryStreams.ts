import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/** Keeps stream positions and snapshot receipts durable across event compaction. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_streams (
    owner TEXT NOT NULL,
    topic TEXT NOT NULL,
    epoch INTEGER NOT NULL DEFAULT 1,
    high_water_mark INTEGER NOT NULL DEFAULT 0,
    earliest_retained INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(owner,topic)
  )`;
  yield* sql`INSERT INTO delivery_streams(owner,topic,epoch,high_water_mark,earliest_retained)
    SELECT owner,topic,1,max(position),min(position) FROM delivery_events GROUP BY owner,topic
    ON CONFLICT(owner,topic) DO NOTHING`;
  yield* sql`INSERT INTO delivery_streams(owner,topic,epoch,high_water_mark,earliest_retained)
    SELECT cursors.owner,cursors.topic,1,max(cursors.offered),coalesce(min(events.position),max(cursors.offered)+1)
    FROM delivery_cursors AS cursors
    LEFT JOIN delivery_events AS events ON events.owner=cursors.owner AND events.topic=cursors.topic
    GROUP BY cursors.owner,cursors.topic
    HAVING max(cursors.offered)>0
    ON CONFLICT(owner,topic) DO UPDATE SET
      high_water_mark=max(delivery_streams.high_water_mark,excluded.high_water_mark),
      earliest_retained=CASE WHEN EXISTS (
        SELECT 1 FROM delivery_events WHERE owner=excluded.owner AND topic=excluded.topic
      ) THEN min(delivery_streams.earliest_retained,excluded.earliest_retained)
      ELSE max(delivery_streams.earliest_retained,excluded.earliest_retained) END`;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_snapshot_receipts (
    owner TEXT NOT NULL,
    topic TEXT NOT NULL,
    consumer TEXT NOT NULL,
    generation INTEGER NOT NULL,
    epoch INTEGER NOT NULL,
    watermark INTEGER NOT NULL,
    digest TEXT NOT NULL,
    receipt_id TEXT NOT NULL,
    committed_at INTEGER NOT NULL,
    PRIMARY KEY(owner,topic,consumer,generation,epoch,watermark)
  )`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS delivery_events_highwater_insert
    AFTER INSERT ON delivery_events
    BEGIN
      INSERT INTO delivery_streams(owner,topic,epoch,high_water_mark,earliest_retained)
      VALUES(NEW.owner,NEW.topic,1,NEW.position,NEW.position)
      ON CONFLICT(owner,topic) DO UPDATE SET
        high_water_mark=max(delivery_streams.high_water_mark,NEW.position),
        earliest_retained=min(delivery_streams.earliest_retained,NEW.position);
    END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS delivery_events_retention_delete
    AFTER DELETE ON delivery_events
    BEGIN
      UPDATE delivery_streams SET earliest_retained=coalesce(
        (SELECT min(position) FROM delivery_events WHERE owner=OLD.owner AND topic=OLD.topic),
        high_water_mark+1
      ) WHERE owner=OLD.owner AND topic=OLD.topic;
    END`;
});
