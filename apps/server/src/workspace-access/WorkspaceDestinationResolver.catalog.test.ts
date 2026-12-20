import { realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { admitWorkspaceFiles } from "./WorkspaceRequest.ts";
import { tmpdir } from "node:os";
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import {
  WorkspaceDestinationResolver,
  makeWorkspaceDestinationResolverLayer,
} from "./WorkspaceDestinationResolver.ts";

const layer = it.layer(
  makeWorkspaceDestinationResolverLayer({
    local: {
      backendId: "backend",
      executionTargetId: "local",
      hostIdentity: "host",
      accountIdentity: "user",
      platform:
        process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux",
      bindingRevision: 1,
    },
    lookupRemote: () => Effect.fail("offline"),
    inspectRemote: () => Effect.die("Discovery must not connect"),
  }).pipe(
    Layer.provide(Layer.merge(ProjectionCatalogQueryLive, ProjectionProjectRepositoryLive)),
    Layer.provideMerge(SqlitePersistenceMemory),
  ),
);

layer("WorkspaceDestinationResolver catalog", (it) => {
  it.effect("binds an exact relative filename to the named project and rejects root changes", () =>
    Effect.gen(function* () {
      const resolver = yield* WorkspaceDestinationResolver;
      const sql = yield* SqlClient.SqlClient;
      const root = mkdtempSync(join(realpathSync(tmpdir()), "workspace-catalog-"));
      try {
        mkdirSync(join(root, "src"));
        writeFileSync(join(root, "src", "index.ts"), "original");
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at,deleting_at,deleted_at) VALUES ('selected','Unique','local',${root},'[]','2026-01-01','2026-01-01','2026-01-01',NULL,NULL)`;
        const service = makeWorkspaceTaskAccess(sql);
        const event = {
          threadId: ThreadId.make("caller"),
          messageId: "msg",
          commandId: "client-id",
        };
        const start = turnStartEvent({ ...event, sequence: 2 });
        if (start.type !== "thread.turn-start-requested") return assert.fail("start");
        const authorized: string[] = [];
        const select = (text: string) =>
          admitWorkspaceFiles(
            service,
            resolver,
            {
              backendId: "backend",
              turnId: "A",
              sessionEpoch: "1",
              start,
              history: [messageEvent({ ...event, sequence: 1, text })],
            },
            undefined,
            (grant) => {
              authorized.push(grant.destination.suffix.join("/"));
              return false;
            },
          );
        assert.equal((yield* select("read ../outside.txt in Unique")).kind, "clarify");
        assert.equal((yield* select("read src/index.ts in @Unique")).kind, "unavailable");
        assert.deepEqual(authorized, ["index.ts"]);
        const project = yield* resolver.resolveProjectAlias("Unique");
        if (!project || !("projectId" in project.request)) return assert.fail("missing project");
        const request = {
          ...project.request,
          file: { relative: "src/index.ts", base: project.destination },
        };
        const file = yield* resolver.resolve(request);
        if (file.status !== "resolved") return assert.fail("missing file");
        assert.equal(file.destination.scope, "file");
        assert.deepEqual(file.destination.suffix, ["index.ts"]);
        const escaped = yield* resolver.resolve({
          ...request,
          file: { ...request.file, relative: "../outside.txt" },
        });
        assert.equal(escaped.status, "unavailable");
        yield* sql`UPDATE projection_projects SET workspace_root=${join(root, "src")} WHERE project_id='selected'`;
        assert.equal((yield* resolver.revalidate(request, file.destination)).status, "unavailable");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );
  it.effect("freezes duplicate names across cold pages with unavailable members", () =>
    Effect.gen(function* () {
      const resolver = yield* WorkspaceDestinationResolver;
      const sql = yield* SqlClient.SqlClient;
      const root = realpathSync(tmpdir());
      const insert = (id: string, target: string, path: string | null) => sql`
      INSERT INTO projection_projects (
        project_id,title,workspace_execution_target_id,workspace_root,scripts_json,
        created_at,updated_at,last_used_at,deleting_at,deleted_at
      ) VALUES (${id}, 'Twin', ${target}, ${path}, '[]',
        '2026-01-01', '2026-01-01', '2026-01-01', NULL, NULL)`;
      yield* insert("cold-0", "local", root);
      assert.equal((yield* resolver.resolveProjectAlias("twin"))?.destination.projectId, "cold-0");
      assert.isNull(yield* resolver.resolveProjectAlias("twi"));
      for (let index = 1; index < 21; index++) yield* insert(`cold-${index}`, "local", root);
      assert.isNull(yield* resolver.resolveProjectAlias("Twin"));
      yield* insert("offline", "ssh:dev", "/home/project");
      yield* insert("rootless", "local", null);
      const result = yield* resolver.search("twin");
      if (result.status !== "candidates") return assert.fail("missing candidates");
      assert.equal(result.truncated, false);
      assert.equal(result.candidates.find((row) => row.projectId === "offline")?.status, "offline");
      assert.equal(
        result.candidates.find((row) => row.projectId === "rootless")?.status,
        "unavailable",
      );
      yield* insert("later", "local", root);
      assert.equal(result.candidates.length, 23);
      assert.isTrue(Object.isFrozen(result.candidates));
      assert.equal(
        (yield* resolver.resolve({ projectId: ProjectId.make("cold-0") })).status,
        "resolved",
      );
      assert.equal(
        (yield* resolver.resolve({ projectId: ProjectId.make("rootless") })).status,
        "unavailable",
      );
      assert.equal(
        (yield* resolver.resolve({ projectId: ProjectId.make("offline") })).status,
        "offline",
      );
    }),
  );
});
