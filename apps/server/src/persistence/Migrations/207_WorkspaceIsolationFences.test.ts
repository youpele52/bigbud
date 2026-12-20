import { makeEntityPurgeCheckpointSql } from "../../deletion/Layers/EntityPurge.sql.checkpoints.ts";
import { purgeManifestDigest } from "../PurgeManifest.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import { thread } from "../../orchestration/QueuedPromptPolicy.test.helpers.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
  WorkspaceIsolationSelectionLive,
} from "../../workspace-access/WorkspaceIsolationSelection.ts";
import { compatibleIsolation } from "../../workspace-access/WorkspacePrivateRuntime.ts";
import { isolatedStart } from "../../workspace-access/WorkspaceTurnRuntime.ts";
import { runMigrations } from "../Migrations.ts";
import { assertDatabaseSchemaNotNewer } from "../Migrations.downgradeGuard.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const options = {
  env: {
    BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:8123/v1",
    BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: "http://127.0.0.1:8124",
    BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: "http://127.0.0.1:8125/v1",
  },
  platform: "darwin" as const,
  arch: "arm64",
};
const memory = NodeSqliteClient.layerMemory();
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 207 });
  return sql;
});

it.effect(
  "207 upgrades the previous schema without inferring any preference; downgrade refuses a newer database",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 206 });
      expect(yield* runMigrations({ toMigrationInclusive: 207 })).toEqual([
        [207, "WorkspaceIsolationFences"],
      ]);
      expect(yield* runMigrations({ toMigrationInclusive: 207 })).toEqual([]);
      expect(yield* sql`SELECT * FROM workspace_isolation_fences`).toEqual([]);
      const columns = yield* sql<{ name: string }>`PRAGMA table_info(workspace_isolation_fences)`;
      expect(columns.map((row) => row.name)).toEqual(["thread_id", "provider"]);
      yield* Effect.flip(sql`INSERT INTO workspace_isolation_fences VALUES('thread','other')`);
      expect(yield* Effect.flip(assertDatabaseSchemaNotNewer(206))).toMatchObject({
        _tag: "DatabaseSchemaNewerThanRuntimeError",
        appliedMigrationId: 207,
      });
    }).pipe(Effect.provide(memory)),
);

it.effect("rolls enable and disable back with the outer transaction, including cached state", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    const choice = makeWorkspaceIsolationSelection(options);
    const rollback = (enable: boolean) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            expect(yield* choice.confirm(sql, "draft", enable, "claudeAgent")).toBe(true);
            expect(choice.confirmed("draft")).toBe(!enable);
            return yield* Effect.fail("rollback" as const);
          }),
        )
        .pipe(Effect.flip);
    expect(yield* rollback(true)).toBe("rollback");
    expect(choice.selected("draft")).toBe(false);
    expect(yield* sql`SELECT * FROM workspace_isolation_fences`).toEqual([]);
    expect(yield* choice.confirm(sql, "draft", true, "claudeAgent")).toBe(true);
    expect(yield* rollback(false)).toBe("rollback");
    expect(choice.confirmed("draft")).toBe(true);
    expect(yield* sql`SELECT * FROM workspace_isolation_fences`).toEqual([
      { thread_id: "draft", provider: "claudeAgent" },
    ]);
    expect(yield* choice.confirm(sql, "draft", false, "copilot")).toBe(false);
    expect(yield* choice.confirm(sql, "draft", false, "claudeAgent")).toBe(true);
    expect(choice.selected("draft")).toBe(false);
    expect(yield* sql`SELECT * FROM workspace_isolation_fences`).toEqual([]);
  }).pipe(Effect.provide(memory)),
);

it.effect(
  "retains all three providers through TTL and a pre-binding restart, even if the endpoint is disabled",
  () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      let now = 0;
      const before = makeWorkspaceIsolationSelection({ ...options, now: () => now });
      for (const provider of ["codex", "claudeAgent", "copilot"] as const) {
        expect(yield* before.confirm(sql, provider, true, provider)).toBe(true);
      }
      now += 24 * 60 * 60 * 1000;
      const live = yield* WorkspaceIsolationSelection.pipe(
        Effect.provide(WorkspaceIsolationSelectionLive),
      );
      const after = makeWorkspaceIsolationSelection(options);
      const disabled = makeWorkspaceIsolationSelection({
        ...options,
        env: { ...options.env, BIGBUD_DISABLE_WORKSPACE_ACCESS: "1" },
      });
      yield* after.hydrate(sql);
      yield* disabled.hydrate(sql);
      for (const provider of ["codex", "claudeAgent", "copilot"] as const) {
        const id = ThreadId.make(provider);
        for (const state of [before, live, after, disabled])
          expect(state.providerFor(id)).toBe(provider);
        expect(disabled.endpointFor(provider)).toBeNull();
        expect(disabled.select("new", true, provider)).toBe(false);
        expect(yield* disabled.confirm(sql, id, false, provider)).toBe(false);
        const interrupted = thread({
          id,
          runtimeMode: "approval-required",
          session: {
            ...thread().session!,
            threadId: id,
            status: "interrupted",
            providerName: provider,
            runtimeMode: "approval-required",
            activeTurnId: null,
          },
        });
        const start = (selection: typeof after, requested: string = provider) =>
          isolatedStart(interrupted, requested, "approval-required", {
            selection,
            directory: { getBinding: () => Effect.succeed(Option.none()) },
            prepare: () => Effect.die("not a send"),
          });
        yield* Effect.flip(start(disabled));
        yield* Effect.flip(start(after, provider === "codex" ? "claudeAgent" : "codex"));
        expect(
          yield* compatibleIsolation(id, provider, undefined).pipe(
            Effect.provideService(WorkspaceIsolationSelection, after),
          ),
        ).toBe(false);
        expect(yield* start(after)).toMatchObject({
          threadId: id,
          endpoint: after.endpointFor(provider),
        });
        expect(after.active(id)).toBe(true);
        expect(yield* after.confirm(sql, id, false, provider)).toBe(false);
      }
    }).pipe(Effect.provide(memory)),
);

it.effect("refuses overflow, never evicts a fence and retires only on completed thread purge", () =>
  Effect.gen(function* () {
    const sql = yield* setup;
    yield* sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<256)
    INSERT INTO workspace_isolation_fences SELECT 'thread-'||i,'copilot' FROM n`;
    yield* Effect.flip(sql`INSERT INTO workspace_isolation_fences VALUES('extra','codex')`);
    const full = makeWorkspaceIsolationSelection(options);
    yield* full.hydrate(sql);
    expect(yield* full.confirm(sql, "extra", true, "codex")).toBe(false);
    expect(yield* full.confirm(sql, "thread-1", true, "copilot")).toBe(true);
    yield* sql`INSERT INTO purge_jobs(job_id,entity_kind,entity_id,phase,status,resource_manifest_json,created_at,updated_at,resource_manifest_digest,manifest_sealed_at)
    VALUES('purge','thread','thread-1','root','running','[]','now','now',${purgeManifestDigest([])},'now')`;
    const count = sql<{ n: number }>`SELECT count(*) AS n FROM workspace_isolation_fences`;
    expect(yield* count).toEqual([{ n: 256 }]);
    const finish = sql`UPDATE purge_jobs SET status='completed' WHERE job_id='purge'`;
    yield* Effect.flip(finish);
    expect(yield* count).toEqual([{ n: 256 }]);
    const checkpoints = makeEntityPurgeCheckpointSql(sql);
    yield* checkpoints.replaceCheckpointRefs({
      jobId: "purge",
      workspaceCwd: "",
      repositoryKind: null,
      workspaceCanonicalPath: null,
      workspaceDevice: null,
      workspaceInode: null,
      gitCommonDirCanonicalPath: null,
      gitCommonDirDevice: null,
      gitCommonDirInode: null,
      checkpointRefs: [],
    });
    yield* checkpoints.markCheckpointRefsVerified("purge");
    yield* finish;
    expect(yield* count).toEqual([{ n: 255 }]);
    const next = makeWorkspaceIsolationSelection(options);
    yield* next.hydrate(sql);
    expect(yield* next.confirm(sql, "extra", true, "codex")).toBe(true);
    expect(next.providerFor("thread-2")).toBe("copilot");
  }).pipe(Effect.provide(memory)),
);
