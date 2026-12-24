import { mkdir, mkdtemp, realpath, rm, writeFile, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it } from "vitest";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import {
  WorkspaceDestinationResolver,
  makeWorkspaceDestinationResolverLayer,
} from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
import { makeWorkspaceCatalog, lookupWorkspaceCatalogReference } from "./WorkspaceCatalog.ts";
import { registerWorkspacePins } from "./WorkspaceCatalogPins.ts";
import { workspaceTurnResolver } from "./WorkspaceTurn.references.ts";
import { workspaceUserSegments } from "./WorkspaceTaskIntent.provenance.ts";
import { admitWorkspaceFiles } from "./WorkspaceRequest.ts";
import {
  flushedEvent,
  queuedPromptEvent,
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";

const threadId = ThreadId.make("durable-draft");
const caller = { threadId, backendId: "backend" };
const init = (root: string, revision: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const isolation = makeWorkspaceIsolationSelection({
      platform: "darwin",
      arch: "arm64",
      env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:8123/v1" },
    });
    yield* isolation.hydrate(sql);
    const access = makeWorkspaceTaskAccess(sql);
    const state = { host: "remote", alias: "builder", generation: revision };
    const resolver = yield* WorkspaceDestinationResolver.pipe(
      Effect.provide(
        makeWorkspaceDestinationResolverLayer({
          local: {
            backendId: caller.backendId,
            executionTargetId: "local",
            hostIdentity: "desk",
            accountIdentity: "account",
            platform: "darwin",
            bindingRevision: revision,
          },
          lookupRemote: (selector) =>
            Effect.succeed(
              "alias" in selector && selector.alias !== state.alias
                ? []
                : [
                    {
                      backendId: caller.backendId,
                      executionTargetId: "ssh:host=builder&transport=agent",
                      hostIdentity: state.host,
                      accountIdentity: "remote-account",
                      platform: "linux",
                      bindingRevision: state.generation,
                    },
                  ],
            ),
          inspectRemote: ({ owner, path, scope }) =>
            Effect.succeed({
              owner,
              scope,
              canonicalRoot: path,
              rootIdentity: "remote-root",
              leafIdentity: "remote-root",
              suffix: [],
            }),
        }).pipe(
          Layer.provide(Layer.merge(ProjectionCatalogQueryLive, ProjectionProjectRepositoryLive)),
        ),
      ),
    );
    registerWorkspacePins(access, { resolver, isolation, sql });
    const catalog = makeWorkspaceCatalog(access, resolver, () => Effect.succeed(true));
    if (revision === 1) {
      expect(yield* isolation.confirm(sql, threadId, true, "codex")).toBe(true);
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at) VALUES('home','Home','local',${join(root, "home")},'[]','now','now','now'),('target','Target','local',${join(root, "target")},'[]','now','now','now')`;
      yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at,worktree_path) VALUES('inventory','target','checkout','{"provider":"codex","model":"test"}','approval-required','default','now','now',${join(root, "tree")})`;
    }
    return { sql, access, resolver, isolation, catalog, state };
  });

it.runIf(process.platform === "darwin")(
  "restores only identity-checked hints after cache expiry and SQLite reopen; fresh queue admission is still required",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-pin-")));
    const db = () => NodeSqliteClient.layer({ filename: join(root, "state.sqlite") });
    const path = join(root, "outside", "note.txt");
    try {
      for (const name of ["outside", "home", "tree", "target"]) {
        await mkdir(join(root, name));
        await writeFile(join(root, name, "note.txt"), "not serialized");
      }
      await symlink(path, join(root, "alias"));
      const pins = await Effect.runPromise(
        Effect.gen(function* () {
          const { catalog, sql, access, isolation, state } = yield* init(root, 1);
          const pick = (path: string, entryKind: "file" | "directory" = "file") =>
            catalog.selectPath({ threadId, path, entryKind, target: { type: "local" } });
          for (const invalid of [
            "/",
            join(root, "alias"),
            `${root}/../escape`,
            join(root, "absent"),
          ])
            expect(yield* pick(invalid)).toBeNull();
          const file = yield* pick(path);
          const folder = yield* pick(join(root, "outside"), "directory");
          const remote = yield* catalog.selectPath({
            threadId,
            path: "/unregistered",
            entryKind: "directory",
            target: { type: "remote", alias: "builder" },
          });
          const project = Effect.gen(function* () {
            const choices = yield* catalog.search({ threadId, query: "Target" });
            return { threadId, choiceId: choices!.choices[0]!.choiceId };
          });
          const tree = yield* catalog.selectProject({
            ...(yield* project),
            worktreePath: join(root, "tree"),
            relativeFile: "note.txt",
          });
          const main = yield* catalog.selectProject({ ...(yield* project) });
          if (!file || !folder || !remote || !tree || !main) throw new Error("Missing selection");
          expect(yield* lookupWorkspaceCatalogReference(access, caller, file.entry)).toBeNull();
          yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,runtime_mode,interaction_mode,created_at,updated_at) VALUES(${threadId},'home','caller','{"provider":"codex","model":"test"}','approval-required','default','now','now')`;
          expect(isolation.activate(threadId)).toBe(true);
          expect(
            JSON.stringify(yield* sql`SELECT snapshot FROM workspace_reference_pins`),
          ).not.toContain("not serialized");
          // A reconnect inside the memory window renews only the generation.
          const live = () => lookupWorkspaceCatalogReference(access, caller, remote.entry);
          expect((yield* live())?.destination.revision).toBe(1);
          state.generation = 3;
          expect((yield* live())?.destination.revision).toBe(3);
          state.host = "other";
          expect(yield* live()).toBeNull();
          state.host = "remote";
          const stranger = { ...caller, threadId: ThreadId.make("other-draft") };
          expect(yield* lookupWorkspaceCatalogReference(access, stranger, remote.entry)).toBeNull();
          yield* sql`UPDATE workspace_reference_pins SET created_at=unixepoch()-86400`;
          return [file, folder, remote, tree, main].map((p) => p.entry);
        }).pipe(Effect.provide(db())),
      );
      await Effect.runPromise(
        Effect.gen(function* () {
          const { access, sql, isolation, resolver, state } = yield* init(root, 2);
          const lookup = (i: number) => lookupWorkspaceCatalogReference(access, caller, pins[i]!);
          expect(yield* lookup(0)).toBeNull();
          expect(isolation.activate(threadId)).toBe(true);
          for (let i = 0; i < pins.length; i++)
            expect((yield* lookup(i))?.destination.revision).toBe(2);
          expect(yield* access.findOpen(caller)).toBeNull();
          state.alias = "changed";
          expect(yield* lookup(2)).toBeNull();
          state.alias = "builder";
          state.host = "other";
          expect(yield* lookup(2)).toBeNull();
          yield* sql`UPDATE projection_threads SET worktree_path=NULL WHERE thread_id='inventory'`;
          expect(yield* lookup(3)).toBeNull();
          yield* sql`UPDATE projection_projects SET title='Other' WHERE project_id='target'`;
          expect(yield* lookup(4)).toBeNull();
          yield* Effect.promise(async () => {
            await rename(path, path + ".old");
            await writeFile(path, "not serialized");
          });
          expect(yield* lookup(0)).toBeNull();
          const commandId = "queue-flush:v2:retry";
          const messageId = "msg";
          const start = turnStartEvent({ threadId, sequence: 4, commandId, messageId });
          if (start.type !== "thread.turn-start-requested") throw new Error("fixture");
          const history = [
            queuedPromptEvent({
              threadId,
              sequence: 1,
              promptId: messageId,
              text: "inspect the attached folder",
              attachments: [
                { ...pins[1]!, type: "path", id: "folder", mimeType: "text/plain", sizeBytes: 0 },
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
          const scoped = yield* workspaceTurnResolver(
            resolver,
            access,
            caller,
            workspaceUserSegments(start, history),
          );
          if (!scoped) throw new Error("missing scoped resolver");
          const admission = yield* admitWorkspaceFiles(access, scoped, {
            ...caller,
            start,
            history,
            turnId: start.eventId,
            sessionEpoch: "new",
          });
          if (admission.kind !== "admitted") throw new Error(admission.kind);
          expect(admission.task.grants.map((g) => g.operation)).toEqual(["browse"]);
          expect(admission.task.grants[0]?.destination.id).not.toBe(
            pins[1]!.workspace.destinationId,
          );
          yield* access.revoke(admission.task);
          expect(yield* lookup(1)).toBeNull();
          expect(yield* sql`SELECT * FROM workspace_reference_pins`).toHaveLength(0);
        }).pipe(Effect.provide(db())),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
