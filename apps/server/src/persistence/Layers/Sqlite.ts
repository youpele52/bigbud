import { Effect, Layer, FileSystem, Path } from "effect";
import { chmod } from "node:fs/promises";
import * as SqlClient from "effect/sql/SqlClient";

import { latestMigrationId, runMigrations } from "../Migrations.ts";
import { assertDatabaseSchemaNotNewer } from "../Migrations.downgradeGuard.ts";
import { UsageSqlClient } from "../Services/UsageSqlClient.ts";
import { ensureProjectionThreadsElevatorSummaryColumns } from "../Migrations/ProjectionThreadsElevatorSummary.columns.ts";
import { ServerConfig } from "../../startup/config.ts";
import { writeStartupProgress } from "../../startup/startupStatus.ts";
import { installTestProjectionThreadParentTriggers } from "./Sqlite.testParentThreads.ts";
import { enableIncrementalAutoVacuumOnFreshDatabase } from "./Sqlite.autoVacuum.ts";

type RuntimeSqliteLayerConfig = {
  readonly filename: string;
  readonly readonly?: boolean;
  readonly spanAttributes?: Record<string, unknown>;
  /** Node only: run this connection in the SQLite worker thread. */
  readonly worker?: boolean;
};

type Loader = {
  layer: (config: RuntimeSqliteLayerConfig) => Layer.Layer<SqlClient.SqlClient>;
};
const defaultSqliteClientLoaders = {
  bun: async (): Promise<Loader> => {
    const { layer } = await import("@effect/sql-sqlite-bun/SqliteClient");
    return {
      layer: (config) =>
        // Effect 4.2 reports open failures as SqlError; keep them fatal, as before.
        Layer.orDie(
          layer({
            ...config,
            // The adapter otherwise defaults both write and create to true, even with readonly.
            readwrite: !config.readonly,
            create: !config.readonly,
            // Only migrateSchema may enable WAL; preflight must never change journal mode.
            disableWAL: true,
          }),
        ),
    };
  },
  node: () => import("../NodeSqliteClient.ts"),
} satisfies Record<string, () => Promise<Loader>>;

const makeRuntimeSqliteLayer = Effect.fn("makeRuntimeSqliteLayer")(function* (
  config: RuntimeSqliteLayerConfig,
) {
  const runtime = process.versions.bun !== undefined ? "bun" : "node";
  const loader = defaultSqliteClientLoaders[runtime];
  const clientModule = yield* Effect.promise<Loader>(loader);
  return clientModule.layer(config);
}, Layer.unwrap);

interface SqlitePersistenceOptions {
  /** Report migration progress on the desktop startup status pipe (primary database only). */
  readonly reportStartupProgress?: boolean;
  /** Run the connection on the SQLite worker thread (default true). */
  readonly worker?: boolean;
}

const restrictDatabaseFiles = (dbPath: string) =>
  Effect.promise(async () => {
    await chmod(dbPath, 0o600);
    for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
      try {
        await chmod(sidecar, 0o600);
      } catch (cause) {
        if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
      }
    }
  });

/** Connection settings, migrations and the persistent schema repairs that follow them. */
const migrateSchema = Effect.fn("migrateSchema")(function* (options: SqlitePersistenceOptions) {
  const sql = yield* SqlClient.SqlClient;
  // Before WAL or any table: only an empty file can still choose its auto-vacuum mode.
  yield* enableIncrementalAutoVacuumOnFreshDatabase();
  yield* sql`PRAGMA journal_mode = WAL;`;
  // In WAL mode NORMAL syncs only at checkpoints, not on every commit. Commits stay atomic and
  // the database cannot corrupt; a power loss or OS crash (not an app crash) can lose the last
  // commits before the next checkpoint. FULL's per-commit fsync caused the remaining 50 ms+
  // worker stalls under maintenance. Per connection: only this writer connection commits.
  yield* sql`PRAGMA synchronous = NORMAL;`;
  yield* sql`PRAGMA foreign_keys = ON;`;
  yield* sql`PRAGMA busy_timeout = 5000;`;
  yield* runMigrations(options.reportStartupProgress ? { onProgress: writeStartupProgress } : {});
  yield* ensureProjectionThreadsElevatorSummaryColumns(sql);
  yield* installTestProjectionThreadParentTriggers();
});

/**
 * Node file databases run on the SQLite worker thread, so migrations, baseline
 * verification and runtime queries never block the event loop. Operational
 * statements share one connection; Usage has its own read-only worker, opened
 * after migrations. Bun development also isolates Usage in a worker.
 * `BIGBUD_SQLITE_WORKER=0` keeps Node connections in-process.
 */
export const makeSqlitePersistenceLive = Effect.fn("makeSqlitePersistenceLive")(function* (
  dbPath: string,
  options: SqlitePersistenceOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

  if (yield* fs.exists(dbPath)) {
    // Even a writable connection that only reads can checkpoint WAL on close. Refuse a newer
    // schema with a read-only probe before building either the writer or the usage reader.
    // A cleanly closed WAL database has no -wal/-shm files, and SQLite cannot open it read-only
    // then (it cannot create -shm). With no WAL there is nothing to checkpoint, so a writable
    // connection that only reads leaves the database unchanged.
    const hasWal = yield* fs.exists(`${dbPath}-wal`);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 5000;`;
      yield* assertDatabaseSchemaNotNewer(latestMigrationId);
    }).pipe(Effect.provide(makeRuntimeSqliteLayer({ filename: dbPath, readonly: hasWal })));
  }

  const operational = Layer.provideMerge(
    Layer.effectDiscard(Effect.andThen(migrateSchema(options), restrictDatabaseFiles(dbPath))),
    makeRuntimeSqliteLayer({
      filename: dbPath,
      worker: options.worker ?? true,
      spanAttributes: {
        "db.name": path.basename(dbPath),
        "service.name": "t3-server",
      },
    }),
  );

  // Depend on the migrated operational layer before opening the second connection.
  // Only publish its dedicated tag: never replace the operational SqlClient service.
  const usage = Layer.unwrap(
    Effect.as(Effect.service(SqlClient.SqlClient), makeUsageSqlitePersistenceLive(dbPath)),
  );
  return usage.pipe(Layer.provideMerge(operational));
}, Layer.unwrap);

const makeUsageSqlitePersistenceLive = (dbPath: string) =>
  Layer.effect(
    UsageSqlClient,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA query_only = ON`;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* sql`PRAGMA busy_timeout = 5000`;
      return sql;
    }),
  ).pipe(
    Layer.provide(
      process.versions.bun !== undefined
        ? Layer.unwrap(
            Effect.map(
              Effect.promise(() => import("../BunSqliteReadClient.ts")),
              (client) => client.layer({ filename: dbPath }),
            ),
          )
        : makeRuntimeSqliteLayer({ filename: dbPath, readonly: true, worker: true }),
    ),
  );

export const makeSqliteReadOnlyPersistenceLive = (dbPath: string) =>
  makeRuntimeSqliteLayer({ filename: dbPath, readonly: true });

export const SqlitePersistenceMemory = Layer.provideMerge(
  Layer.effectDiscard(migrateSchema({})),
  makeRuntimeSqliteLayer({ filename: ":memory:" }),
);

export const layerConfig = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), ({ dbPath }) =>
    makeSqlitePersistenceLive(dbPath, { reportStartupProgress: true }),
  ),
);
