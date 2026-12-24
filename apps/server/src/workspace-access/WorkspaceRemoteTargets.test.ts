import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { makeSavedWorkspaceTarget } from "./WorkspaceRemoteTargets.ts";

it.layer(SqlitePersistenceMemory)("WorkspaceRemoteTargets", (it) => {
  it.effect(
    "requires both saved ownership and independent exact SSH approval, including all alias collisions",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const first = "ssh:host=office&user=one&transport=agent";
        const second = "ssh:host=office&user=two&transport=agent";
        const direct = "ssh:host=direct&transport=direct-ssh";
        const saved = makeSavedWorkspaceTarget(sql, async () => [first, direct]);
        const denied = (id: string) => Effect.flip(saved({ executionTargetId: id }));
        const add = (target: string) => sql`INSERT INTO projection_projects
        (project_id,title,workspace_execution_target_id,workspace_root,scripts_json,
        created_at,updated_at,last_used_at,deleting_at,deleted_at)
        VALUES (${target},'test',${target},'/data','[]','2026-01-01','2026-01-01','2026-01-01',NULL,NULL)`;
        assert.equal(yield* denied(first), "untrusted");
        yield* add(first);
        assert.equal(yield* saved({ alias: "OFFICE" }), first);
        yield* add(second);
        assert.equal(yield* Effect.flip(saved({ alias: "office" })), "untrusted");
        assert.equal(yield* denied(second), "untrusted");
        assert.equal(yield* saved({ executionTargetId: first }), first);
        yield* add(direct);
        assert.equal(yield* denied(direct), "unavailable");
        yield* sql`UPDATE projection_projects SET deleting_at='now' WHERE project_id=${first}`;
        assert.equal(yield* denied(first), "untrusted");
      }),
  );
});
