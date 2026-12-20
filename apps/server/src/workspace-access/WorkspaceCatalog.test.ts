import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { workspaceTurnResolver } from "./WorkspaceTurn.references.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";
import { resolveLiteral } from "./WorkspaceRequest.ts";
import {
  queuedPromptEvent,
  flushedEvent,
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WORKSPACE_ACCESS_METHODS as methods,
  WORKSPACE_CATALOG_LIMIT,
} from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { makeWsRpcWorkspaceIsolationHandlers } from "../ws/wsRpcHandlers.workspaceIsolation.ts";
import { lookupWorkspaceCatalogReference } from "./WorkspaceCatalog.ts";
import {
  WorkspaceDestinationResolver,
  makeWorkspaceDestinationResolverLayer,
} from "./WorkspaceDestinationResolver.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";
import { makeWorkspaceTaskAccess, WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";

const threadId = ThreadId.make("catalog-draft");
const backendId = "backend";
const caller = { threadId, backendId };
const projectId = ProjectId.make("home");
const platform =
  process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux";
const target = "ssh:host=builder&user=secret-user&transport=agent";
const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM projection_threads`;
  yield* sql`DELETE FROM projection_projects`;
  const access = makeWorkspaceTaskAccess(sql);
  const selection = makeWorkspaceIsolationSelection({
    env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:4455/v1" },
    platform: "darwin",
    arch: "arm64",
  });
  const state = {
    active: false,
    archived: false,
    remoteReads: 0,
    generation: 1,
    root: "root",
    online: true,
  };
  const remote = {
    backendId,
    executionTargetId: target,
    hostIdentity: "machine-id",
    accountIdentity: "uid:12",
    platform: "linux" as const,
  };
  const resolver = yield* WorkspaceDestinationResolver.pipe(
    Effect.provide(
      makeWorkspaceDestinationResolverLayer({
        local: {
          backendId,
          executionTargetId: "local",
          hostIdentity: "desktop",
          accountIdentity: "user",
          platform,
          bindingRevision: 1,
        },
        remoteCandidate: () => Effect.succeed("available" as const),
        lookupRemote: () =>
          state.online
            ? Effect.succeed([{ ...remote, bindingRevision: state.generation }])
            : Effect.fail("offline" as const),
        inspectRemote: ({ owner, path, scope }) =>
          Effect.sync(() => {
            state.remoteReads++;
            if (scope === "file") {
              expect(path).toMatch(/^\/work\/(?:tree|twin)\/src\/note.md$/u);
              return {
                owner,
                canonicalRoot: path.slice(0, -8),
                rootIdentity: "parent",
                leafIdentity: "leaf",
                scope,
                suffix: ["note.md"],
              };
            }
            expect(["/work/twin", "/work/tree"]).toContain(path);
            return {
              owner,
              canonicalRoot: path,
              rootIdentity: state.root,
              leafIdentity: state.root,
              scope,
              suffix: [],
            };
          }),
      }).pipe(
        Layer.provide(Layer.merge(ProjectionCatalogQueryLive, ProjectionProjectRepositoryLive)),
      ),
    ),
  );
  const handlers = yield* makeWsRpcWorkspaceIsolationHandlers({
    orchestrationEngine: {
      withWorkspaceBarrier: (effect) => effect,
      resolveThreadOwnership: (id) => {
        const base = { threadId: id, serverEpoch: "1", canonicalRevision: 1 };
        return Effect.succeed(
          state.active
            ? {
                ...base,
                status: state.archived ? ("archived" as const) : ("active" as const),
                projectId,
              }
            : {
                ...base,
                status: "absent" as const,
                reusePolicy: "canonical-identity-unclaimed" as const,
              },
        );
      },
    },
    providerService: { listSessions: () => Effect.succeed([]) },
  }).pipe(
    Effect.provideService(WorkspaceIsolationSelection, selection),
    Effect.provideService(WorkspaceTaskAccess, access),
    Effect.provideService(WorkspaceDestinationResolver, resolver),
  );
  const add = (id: string, targetId: string, path: string) =>
    sql`INSERT INTO projection_projects(project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at) VALUES(${id},'Twin',${targetId},${path},'[]','2026-01-01','2026-01-01','2026-01-01')`;
  yield* add(projectId, "local", realpathSync(tmpdir()));
  yield* add("remote", target, "/work/twin");
  const activate = Effect.gen(function* () {
    yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at) VALUES(${threadId},${projectId},'test','{"provider":"codex","model":"test"}','approval-required','default','now','now')`;
    state.active = true;
    expect(selection.activate(threadId)).toBe(true);
  });
  return {
    state,
    access,
    sql,
    selection,
    add,
    activate,
    resolver,
    search: handlers[methods.catalog],
    select: handlers[methods.selectProject],
    toggle: handlers[methods.selectIsolation],
  };
});

it.layer(SqlitePersistenceMemory)("initial workspace project catalog", (test) => {
  test.effect(
    "scopes bounded metadata choices to selected drafts and exact activated callers",
    () =>
      Effect.gen(function* () {
        const { state, search, select, toggle, access, sql, activate, add } = yield* fixture;
        const searchInput = { threadId, query: "Twin" };
        expect(yield* search(searchInput)).toBeNull();
        yield* toggle({ threadId, selected: true });
        for (let i = 0; i < 18; i++) yield* add(`extra-${i}`, "local", realpathSync(tmpdir()));
        const page = yield* search(searchInput);
        expect(page?.choices).toHaveLength(WORKSPACE_CATALOG_LIMIT);
        expect(page?.truncated).toBe(true);
        expect(page?.choices[0]?.hostLabel).toBe("This computer");
        const choice = page?.choices.find((c) => c.hostLabel === "SSH · builder");
        if (!choice) throw new Error("missing remote choice");
        expect(state.remoteReads).toBe(0);
        expect(JSON.stringify(page)).not.toMatch(/secret-user|machine-id|uid:12/);
        expect(yield* select({ threadId, choiceId: "remote" })).toBeNull();
        expect(
          yield* select({ threadId: ThreadId.make("other"), choiceId: choice.choiceId }),
        ).toBeNull();
        const forged = {
          threadId,
          choiceId: choice.choiceId,
          path: "/unrelated",
          projectId: "home",
        };
        const picked = yield* select(forged);
        expect(yield* select(forged)).toBeNull();
        if (!picked) throw new Error("expected selection");
        const { entry } = picked;
        expect(entry).toMatchObject({
          name: "Twin",
          path: "/work/twin",
          entryKind: "directory",
          workspace: { kind: "project", hostId: "machine-id", hostLabel: "SSH · builder" },
        });
        expect(yield* lookupWorkspaceCatalogReference(access, caller, entry)).toBeNull();
        yield* activate;
        for (const field of [
          { name: "different" },
          { path: "/work/twin/" },
          { entryKind: "file" as const },
          ...[
            { hostId: "other" },
            { hostLabel: "other" },
            { kind: "path" as const },
            { destinationId: "catalog:missing" },
          ].map((change) => ({ workspace: { ...entry.workspace, ...change } })),
        ]) {
          expect(
            yield* lookupWorkspaceCatalogReference(access, caller, { ...entry, ...field }),
          ).toBeNull();
        }
        expect(
          yield* lookupWorkspaceCatalogReference(access, { ...caller, backendId: "other" }, entry),
        ).toBeNull();
        expect(
          yield* lookupWorkspaceCatalogReference(access, { ...caller, threadId: "other" }, entry),
        ).toBeNull();
        expect(
          yield* lookupWorkspaceCatalogReference(makeWorkspaceTaskAccess(sql), caller, entry),
        ).toBeNull();
        expect(state.remoteReads).toBe(1);
        expect(
          (yield* lookupWorkspaceCatalogReference(access, caller, entry))?.destination.projectId,
        ).toBe("remote");
        expect(yield* sql`SELECT 1 FROM workspace_tasks`).toHaveLength(0);
        state.archived = true;
        expect(yield* lookupWorkspaceCatalogReference(access, caller, entry)).toBeNull();
        expect(yield* search(searchInput)).toBeNull();
      }),
  );
  for (const tree of [undefined, "/work/tree"]) {
    test.effect(
      `keeps host and ${tree ? "worktree" : "project"} file pins on queued delivery and replay`,
      () =>
        Effect.gen(function* () {
          const { select, search, sql, toggle, activate, access, resolver, state } = yield* fixture;
          yield* toggle({ threadId, selected: true });
          yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at,worktree_path) VALUES('inventory','remote','worktree','{"provider":"codex","model":"test"}','approval-required','default','now','now','/work/tree')`;
          const choose = Effect.gen(function* () {
            const page = yield* search({ threadId, query: "Twin" });
            const choiceId = page?.choices.find((c) => c.hostLabel === "SSH · builder")?.choiceId;
            if (!choiceId) throw new Error("missing remote choice");
            return { threadId, choiceId };
          });
          expect(yield* select({ ...(yield* choose), worktreePath: "/work/unknown" })).toBeNull();
          expect(yield* select({ ...(yield* choose), relativeFile: "/etc/sibling" })).toBeNull();
          expect(state.remoteReads).toBe(0);
          expect(yield* select({ ...(yield* choose), relativeFile: "../sibling" })).toBeNull();
          const picked = yield* select({
            ...(yield* choose),
            ...(tree ? { worktreePath: tree } : {}),
            relativeFile: "src/note.md",
          });
          if (!picked) throw new Error("missing file");
          const { entry } = picked;
          expect(entry).toMatchObject({
            name: "note.md",
            entryKind: "file",
            path: `${tree ?? "/work/twin"}/src/note.md`,
            workspace: { hostId: "machine-id", kind: tree ? "worktree" : "path" },
          });
          const text = "read the attached file";
          const commandId = "queue-flush:v2:attempt";
          const messageId = "msg";
          const history = [
            queuedPromptEvent({
              threadId,
              sequence: 1,
              promptId: messageId,
              text,
              attachments: [
                { ...entry, type: "path", id: "file", mimeType: "text/plain", sizeBytes: 0 },
              ],
            }),
            flushedEvent({ threadId, sequence: 2, commandId, messageIds: [messageId] }),
            messageEvent({
              threadId,
              sequence: 3,
              commandId,
              messageId,
              text: "edit another project",
            }),
          ];
          const start = turnStartEvent({ threadId, sequence: 4, commandId, messageId });
          if (start.type !== "thread.turn-start-requested") throw new Error("fixture start");
          yield* activate;
          for (let i = 0; i < 2; i++) {
            const origins = workspaceUserSegments(start, JSON.parse(JSON.stringify(history)));
            expect(origins[0]?.text).toBe(text);
            const scoped = yield* workspaceTurnResolver(resolver, access, caller, origins);
            if (!scoped) throw new Error("missing reference");
            const verified = yield* resolveLiteral(
              scoped,
              { literal: "the attached file", start: 5, end: text.length },
              origins[0]!,
            );
            expect(verified?.destination).toMatchObject({
              projectId: "remote",
              scope: "file",
              leafIdentity: "leaf",
              owner: { executionTargetId: target },
            });
          }
          if (tree)
            yield* sql`UPDATE projection_threads SET worktree_path='/work/replaced' WHERE thread_id='inventory'`;
          else state.root = "replaced";
          expect(yield* lookupWorkspaceCatalogReference(access, caller, entry)).toBeNull();
          expect(yield* sql`SELECT 1 FROM workspace_tasks`).toHaveLength(0);
        }),
    );
  }
  for (const change of ["offline", "root", "generation", "deselect", "relocate"] as const)
    test.effect(`revalidates a ${change} selection`, () =>
      Effect.gen(function* () {
        const { state, search, select, toggle, access, activate, sql } = yield* fixture;
        yield* toggle({ threadId, selected: true });
        const page = yield* search({ threadId, query: "Twin" });
        const choice = page?.choices.find((c) => c.hostLabel === "SSH · builder");
        if (!choice) throw new Error("missing project");
        if (change === "relocate") {
          yield* sql`UPDATE projection_projects SET workspace_root='/work/other' WHERE project_id='remote'`;
          expect(yield* select({ threadId, choiceId: choice.choiceId })).toBeNull();
          return;
        }
        const selected = yield* select({ threadId, choiceId: choice.choiceId });
        if (!selected) throw new Error("missing selection");
        if (change === "deselect") {
          yield* toggle({ threadId, selected: false });
          yield* toggle({ threadId, selected: true });
        }
        yield* activate;
        if (change === "root") state.root = "changed";
        if (change === "generation") {
          // A reconnect renews only the connection generation after full revalidation,
          // the same path as memory expiry or restart. It never creates a task.
          state.generation++;
          const renewed = yield* lookupWorkspaceCatalogReference(access, caller, selected.entry);
          expect(renewed?.destination.revision).toBe(state.generation);
          expect(yield* sql`SELECT 1 FROM workspace_tasks`).toHaveLength(0);
          state.root = "changed";
        }
        if (change === "offline") state.online = false;
        expect(yield* lookupWorkspaceCatalogReference(access, caller, selected.entry)).toBeNull();
      }),
    );
});
