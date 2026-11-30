import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  commitLegacyRetirement,
  LEGACY_RETIREMENT_PROFILE_SCOPE,
} from "../persistence/Layers/LegacyRetirement.ts";
import { rotateSshOwnerWriterAndHydrate } from "../persistence/Layers/SshOwnerTransitions.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { hydrateSshOwnerClientTarget } from "./sshOwnerClient.storage.ts";
import {
  resetSshOwnerStartupGateForTest,
  runSshOwnerProductionStartup,
} from "./sshOwnerProductionStartup.ts";
import { installedSshOwnerWriterEpoch, installSshOwnerWriterEpoch } from "./sshOwnerWriterEpoch.ts";

const storedEpoch = (sql: SqlClient.SqlClient) =>
  sql<{
    readonly epoch: string;
  }>`SELECT writer_epoch AS epoch FROM ssh_owner_writer WHERE singleton = 1`.pipe(
    Effect.map(([row]) => row?.epoch),
  );

const migrated = Effect.gen(function* () {
  yield* runMigrations({ toMigrationInclusive: 185 });
  return yield* SqlClient.SqlClient;
});

it.effect("installs the writer epoch at takeover, before admission opens", () =>
  Effect.gen(function* () {
    resetSshOwnerStartupGateForTest();
    const sql = yield* migrated;
    yield* commitLegacyRetirement(sql, {
      profileScope: LEGACY_RETIREMENT_PROFILE_SCOPE,
      artifactId: "build-a",
      decision: "drain-now",
      drainedLeases: [],
      pendingItems: [],
    });
    assert.equal(yield* storedEpoch(sql), undefined);
    const atHydration: Array<string | undefined> = [];
    const outcome = yield* runSshOwnerProductionStartup({
      sql,
      profileScope: "/state",
      legacyProfileScope: LEGACY_RETIREMENT_PROFILE_SCOPE,
      artifactPath: "/fake/owner",
      assertLockHeld: Effect.void,
      ownerPresent: Effect.succeed(true),
      startOwner: Effect.succeed({
        profile: "remote-backend",
        artifactPath: "/fake/owner",
        hydrate: () =>
          storedEpoch(sql).pipe(
            Effect.map((epoch) => void atHydration.push(epoch)),
            Effect.orDie,
          ),
      }),
      onOutcome: () => Effect.void,
    });
    assert.equal(outcome.kind, "open");
    const takeover = yield* storedEpoch(sql);
    assert.isString(takeover);
    // The epoch was committed before the owner hydrated (and so before admission).
    assert.deepEqual(atHydration, [takeover]);
    assert.equal(installedSshOwnerWriterEpoch(sql), takeover);

    // Every later target request shares the takeover epoch; nothing rotates.
    const first = yield* Effect.promise(() => hydrateSshOwnerClientTarget(sql, "ssh:a"));
    const second = yield* Effect.promise(() => hydrateSshOwnerClientTarget(sql, "ssh:b"));
    assert.equal(first.writerEpoch, takeover);
    assert.equal(second.writerEpoch, takeover);
    assert.equal(yield* storedEpoch(sql), takeover);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("keeps compare-and-swap: a foreign writer fences later requests", () =>
  Effect.gen(function* () {
    const sql = yield* migrated;
    const mine = yield* installSshOwnerWriterEpoch(sql);
    assert.equal(mine.kind, "hydrated");
    if (mine.kind !== "hydrated") return;
    const foreign = yield* rotateSshOwnerWriterAndHydrate(sql, mine.writerEpoch);
    assert.equal(foreign.kind, "hydrated");
    const fenced = yield* Effect.promise(() =>
      hydrateSshOwnerClientTarget(sql, "ssh:a").then(
        () => "hydrated",
        (error: Error) => error.message,
      ),
    );
    assert.notEqual(fenced, "hydrated");
    // A stale compare value is refused rather than overwriting the current writer.
    const stale = yield* rotateSshOwnerWriterAndHydrate(sql, mine.writerEpoch);
    assert.equal(stale.kind, "epochMismatch");
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
