import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// The profile database is the authority for one server. All keys are additionally
// scoped to a producer/consumer namespace, never to a renderer connection ID.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_dispatchers (
    owner TEXT PRIMARY KEY, holder TEXT NOT NULL, generation INTEGER NOT NULL, expires INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_jobs (
    owner TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
    digest TEXT NOT NULL, state TEXT NOT NULL, due INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
    lease TEXT, generation INTEGER, expires INTEGER, receipt TEXT, PRIMARY KEY(owner,id))`;
  yield* sql`CREATE INDEX IF NOT EXISTS delivery_ready ON delivery_jobs(owner,state,due)`;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_events (
    owner TEXT NOT NULL, topic TEXT NOT NULL, position INTEGER NOT NULL, id TEXT NOT NULL,
    payload TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(owner,topic,position), UNIQUE(owner,topic,id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_cursors (
    owner TEXT NOT NULL, topic TEXT NOT NULL, consumer TEXT NOT NULL, generation INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0, offered INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,topic,consumer))`;
  yield* sql`CREATE TABLE IF NOT EXISTS delivery_inbox (
    owner TEXT NOT NULL, topic TEXT NOT NULL, consumer TEXT NOT NULL, position INTEGER NOT NULL,
    item TEXT NOT NULL, PRIMARY KEY(owner,topic,consumer,position))`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_policy (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, policy TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_installations (
    id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, skipped TEXT, offered TEXT, checked INTEGER, evidence TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_incidents (
    id TEXT PRIMARY KEY, installation TEXT NOT NULL, state TEXT NOT NULL, origin TEXT,
    title TEXT NOT NULL, suggestion TEXT NOT NULL, detail TEXT, child TEXT, created INTEGER NOT NULL,
    evidence TEXT, expires INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_notifications (
    id TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`;
  yield* sql`CREATE TABLE IF NOT EXISTS maintenance_receipts (
    id TEXT PRIMARY KEY, phase TEXT NOT NULL, version TEXT, updated INTEGER NOT NULL)`;
});
