import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageId, ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { thread } from "../orchestration/QueuedPromptPolicy.test.helpers.ts";
import { isolatedStart } from "./WorkspaceTurnRuntime.ts";
import { startIsolatedSession } from "../provider/Layers/Codex/Adapter.destination.ts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it, vi } from "vitest";
import { CodexAppServerManager } from "../codex/codexAppServerManager.ts";
import {
  beginCodexDestination,
  settleCodexDestination,
} from "../codex/codexAppServerManager.destination.ts";
import { qualifiedCodexSession } from "../codex/codexAppServerManager.isolation.ts";
import { readResumeThreadId } from "../codex/codexAppServerManager.utils.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RemoteAgentRuntimeOwnersLive } from "../persistence/Layers/RemoteAgentRuntimeBindings.ts";
import { RemoteAgentRuntimeOwners } from "../persistence/Layers/RemoteAgentRuntimeBindings.service.ts";
import { BackendInstance } from "../startup/backendInstance.ts";
import { WorkspaceDestinationResolverLive } from "./WorkspaceDestinationOwners.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import { target } from "./WorkspaceRemote.fixture.ts";
import { linuxFixtureAvailable, linuxTransport } from "./WorkspaceRemoteLinux.fixture.ts";

const threadId = ThreadId.make("local-fixture");
const remoteHome = ThreadId.make("remote-fixture");
const callerTarget = "ssh:host=caller&transport=agent";
const check = (id: string) => ({
  tool: "destination_check" as const,
  arguments: { destinationId: id, check: "bytes" },
  requestId: "bytes",
});
const binaryPath = process.env.BIGBUD_TEST_ISOLATED_CODEX_BINARY;
const layer = WorkspaceDestinationResolverLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      Layer.succeed(BackendInstance, {
        machineId: `machine-v1:${"b".repeat(64)}`,
        stateDir: "/state",
        nonce: "fixture",
        assertHeld: async () => {},
        hostname: "local",
        lockPath: "/fixture.lock",
        startedAt: null,
        pid: 1,
        classifyOwner: () => "live",
      }),
      RemoteAgentRuntimeOwnersLive,
      ProjectionCatalogQueryLive,
      ProjectionProjectRepositoryLive,
      OrchestrationEventStoreLive,
    ),
  ),
  Layer.provideMerge(SqlitePersistenceMemory),
);

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const store = yield* RemoteAgentRuntimeOwners;
  const resolver = yield* WorkspaceDestinationResolver;
  const backendId = resolver.localOwner!.backendId;
  for (const [id, title, executionTargetId, root] of [
    ["home", "Home", "local", "/home"],
    ["remote-home", "Caller", callerTarget, "/other"],
    ["project", "Atlas", target, "/fixture"],
  ] as const) {
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at,deleting_at,deleted_at)
      VALUES (${id},${title},${executionTargetId},${root},'[]','2026-01-01','2026-01-01','2026-01-01',NULL,NULL)`;
  }
  for (const [id, project, workspace] of [
    [threadId, "home", "local"],
    [remoteHome, "remote-home", callerTarget],
  ] as const) {
    yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,purpose,model_selection_json,runtime_mode,interaction_mode,workspace_execution_target_id,provider_runtime_execution_target_id,created_at,updated_at)
      VALUES (${id},${project},'caller','standard','{"provider":"codex","model":"gpt-5-codex"}','approval-required','default',${workspace},'local','2026-01-01','2026-01-01')`;
  }
  const forbidden = vi.fn(async (): Promise<never> => {
    throw new Error("local fallback");
  });
  const boot = () => {
    const access = makeWorkspaceTaskAccess(sql);
    const coordinator = makeWorkspaceTurnCoordinator({
      memory: {
        read: ({ scope, projectId }) =>
          Effect.succeed({ scope, projectId, content: "", updatedAt: "" }),
      },
      access,
      resolver,
      events,
      sql,
      agent: { getConnection: forbidden, getWorkspaceClient: forbidden },
    });
    return { access, coordinator };
  };
  let services = boot();
  const restart = () => {
    services = boot();
  };
  let n = 0;
  const send = Effect.fn("WorkspaceRemoteCoordinator.send")(function* (
    text: string,
    id = threadId,
  ) {
    const event = { threadId: id, messageId: MessageId.make(`m-${++n}`), commandId: `client-${n}` };
    yield* events.append(messageEvent({ ...event, sequence: 2 * n - 1, text }));
    const start = turnStartEvent({ ...event, sequence: 2 * n });
    if (start.type !== "thread.turn-start-requested") throw new Error("turn");
    const stored = yield* events.append({
      ...start,
      payload: { ...start.payload, runtimeMode: "approval-required" },
    });
    const { coordinator, access } = services;
    const prepared = yield* coordinator.prepare({
      ...event,
      remoteHome: id !== threadId,
      sequence: stored.sequence,
      sessionEpoch: 1,
    });
    const active = yield* access.findOpen({ backendId, threadId: id });
    return { ...prepared, task: active?.task, sequence: stored.sequence };
  });
  return { send, forbidden, resolver, store, sql, restart };
});

// The native session runs in the real isolated sandbox. No model request is sent;
// drive its turn acknowledgement and dispatcher directly with fixture turn IDs.
it.runIf(linuxFixtureAvailable && !!binaryPath)(
  "admits remote routes from cold SQL state, fences disconnects and reopens only a matching Linux owner",
  async () => {
    if (!binaryPath) throw new Error("native sandbox fixture missing");
    const remote = linuxTransport();
    const home = await realpath(await mkdtemp(join(tmpdir(), "remote-coordinator-")));
    const manager = new CodexAppServerManager();
    const input = {
      binaryPath,
      cwd: home,
      threadId,
      runtimeMode: "approval-required" as const,
      sessionEpoch: 1,
      isolatedEndpoint: "http://127.0.0.1:1/v1",
    };
    try {
      const session = await manager.startSession(input);
      const context = qualifiedCodexSession(threadId, 1);
      const native = readResumeThreadId(session);
      if (!context || !native) throw new Error("session not qualified");
      await Effect.runPromise(
        Effect.gen(function* () {
          const { send, forbidden, resolver, store, sql, restart } = yield* setup;
          const { pool, binding, opened, create, registry } = remote;
          yield* Effect.promise(() => store.bindConnection(target, binding.connectionId, binding));
          const cold = yield* send("read /fixture/original on fixture");
          expect(cold.turn).toBeNull();
          expect(cold.task).toBeUndefined();
          expect((yield* send("inspect @Atlas")).turn).toBeNull();
          expect(forbidden).not.toHaveBeenCalled();
          expect(create).not.toHaveBeenCalled();
          expect(opened).not.toHaveBeenCalled();
          yield* Effect.promise(() => pool.get(target));
          expect((yield* send("list my projects")).notice).toContain("Atlas");
          expect(registry).not.toHaveBeenCalled();
          expect(opened).not.toHaveBeenCalled();
          const admit = Effect.fn("WorkspaceRemoteCoordinator.admit")(function* (text: string) {
            const { turn, task, notice, sequence } = yield* send(text);
            const grant = task?.grants[0];
            if (!turn || !grant) throw new Error(notice);
            const { admission, dispatch } = turn;
            expect(grant.destination.owner.executionTargetId).toBe(target);
            expect(grant.destination.owner.platform).toBe("linux");
            expect(grant.destination.owner.accountIdentity).toBe("uid:65534");
            const destinationId = grant.destination.id;
            const invoke = (call: Parameters<typeof dispatch>[1]) =>
              Effect.promise(() => dispatch(admission, call));
            expect(
              (yield* invoke({
                tool: "destination_metadata",
                arguments: { destinationId },
                requestId: "early",
              })).success,
            ).toBe(false);
            beginCodexDestination(context, native, admission);
            settleCodexDestination(context, admission, `turn-${sequence}`);
            return { invoke, grant, destinationId, taskId: task!.taskId };
          });
          const direct = yield* admit("read /fixture/original on fixture");
          expect(direct.grant.destination.projectId).toBeUndefined();
          const result = yield* direct.invoke(check(direct.destinationId));
          expect(result.success).toBe(true);
          expect(result.contentItems).toEqual([
            { type: "inputText", text: JSON.stringify({ status: "succeeded", bytes: 5 }) },
          ]);
          expect(resolver.currentRemote(target)?.connection).not.toBe(pool.liveConnection(target));
          expect(opened).toHaveBeenCalledTimes(1);
          pool.close(target);
          const lost = yield* direct.invoke({ ...check(direct.destinationId), requestId: "lost" });
          expect(lost.success).toBe(false);
          const suspended = yield* send("continue");
          expect(suspended.task?.status).toBe("suspended");
          expect(suspended.turn).toBeNull();
          expect(opened).toHaveBeenCalledTimes(1);
          expect(create).toHaveBeenCalledTimes(1);
          restart(); // The new access generation has only SQLite history and frozen grants.
          expect(resolver.currentRemote(target)).toBeUndefined();
          yield* Effect.promise(() => pool.get(target));
          const renewed = yield* admit("continue");
          expect(renewed.taskId).toBe(direct.taskId);
          expect(renewed.destinationId).toBe(direct.destinationId);
          expect(renewed.grant.destination.revision).not.toBe(direct.grant.destination.revision);
          expect((yield* renewed.invoke(check(renewed.destinationId))).success).toBe(true);
          expect(
            (yield* direct.invoke({ ...check(direct.destinationId), requestId: "stale" })).success,
          ).toBe(false);
          const project = yield* admit("inspect @Atlas");
          expect(project.grant).toMatchObject({
            operation: "browse",
            destination: { projectId: "project", scope: "subtree" },
          });
          const listing = yield* project.invoke({
            tool: "destination_list",
            arguments: { destinationId: project.destinationId },
            requestId: "list",
          });
          expect(listing.success).toBe(true);
          expect(JSON.stringify(listing)).toContain("original");
          const loose = yield* admit("inspect folder /scratch on fixture");
          expect(loose.grant.destination.projectId).toBeUndefined();
          expect(
            (yield* loose.invoke({
              tool: "destination_list",
              arguments: { destinationId: loose.destinationId },
              requestId: "adhoc",
            })).success,
          ).toBe(true);
          yield* sql`INSERT INTO projection_projects(project_id,title,workspace_execution_target_id,workspace_root,scripts_json,created_at,updated_at,last_used_at)
            VALUES ('scratch','Scratch',${target},'/scratch','[]','2026-01-01','2026-01-01','2026-01-01')`;
          const createFile = yield* admit("create report.txt in @Scratch");
          expect(createFile.grant).toMatchObject({
            operation: "create",
            destination: { projectId: "scratch", leafIdentity: null },
          });
          expect(
            (yield* createFile.invoke({
              tool: "destination_create",
              arguments: { destinationId: createFile.destinationId, content: "fixture text" },
              requestId: "create",
            })).success,
          ).toBe(true);
          const read = yield* admit("read report.txt in @Scratch");
          const readback = yield* read.invoke({
            tool: "destination_read",
            arguments: { destinationId: read.destinationId },
            requestId: "read",
          });
          expect(readback.success).toBe(true);
          expect(JSON.stringify(readback)).toContain("fixture text");
          // Inventory evidence comes from an existing projected thread. No Git operation.
          const worktreeRequest = 'read report.txt in worktree "/scratch" in Atlas on fixture';
          expect((yield* send(worktreeRequest)).turn).toBeNull();
          yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,purpose,model_selection_json,runtime_mode,interaction_mode,workspace_execution_target_id,provider_runtime_execution_target_id,worktree_path,created_at,updated_at)
            VALUES ('inventory','project','inventory','standard','{"provider":"codex","model":"gpt-5.5"}','approval-required','default',${target},'local','/scratch','2026-01-01','2026-01-01')`;
          const tree = yield* admit(worktreeRequest);
          expect(tree.grant.destination).toMatchObject({
            projectId: "project",
            worktreePath: "/scratch",
          });
          expect((yield* tree.invoke(check(tree.destinationId))).success).toBe(true);
          yield* sql`UPDATE projection_threads SET worktree_path=NULL WHERE thread_id='inventory'`;
          expect(
            (yield* tree.invoke({ ...check(tree.destinationId), requestId: "retired" })).success,
          ).toBe(false);
          expect(forbidden).not.toHaveBeenCalled();
          expect(opened).toHaveBeenCalledTimes(2);
          // A remote home cannot grant access to a bare path on the desktop.
          expect((yield* send("read /fixture/original", remoteHome)).turn).toBeNull();
          // With a verified project and an explicit local provider, admit an
          // isolated remote-home session without looking up /fixture on the Mac.
          const remoteId = ThreadId.make("owned-remote");
          const homeThread = thread({
            id: remoteId,
            projectId: ProjectId.make("project"),
            session: null,
            runtimeMode: "approval-required",
            providerRuntimeExecutionTargetId: "local",
            workspaceExecutionTargetId: target,
            executionTargetId: target,
          });
          vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", remoteId);
          vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", input.isolatedEndpoint);
          const verified = yield* isolatedStart(homeThread, "codex", "approval-required", {
            selection: undefined,
            directory: undefined,
            resolver,
            prepare: () => Effect.die("not a send"),
          });
          expect(verified).toMatchObject({
            remoteHome: { executionTargetId: target, cwd: "/fixture" },
          });
          const remoteSession = yield* Effect.promise(() =>
            startIsolatedSession(
              manager,
              {
                threadId: remoteId,
                sessionEpoch: 1,
                runtimeMode: "approval-required",
                providerRuntimeExecutionTargetId: "local",
                workspaceExecutionTargetId: target,
                executionTargetId: target,
                cwd: "/fixture",
              },
              binaryPath,
              verified,
            ),
          );
          expect(remoteSession.workspaceExecutionTargetId).toBe(target);
          expect(remoteSession.cwd).toBe("/fixture");
          manager.stopSession(remoteId);
          // An admission from another thread still cannot cross this boundary.
          const homeTurn = yield* send("read /fixture/original on fixture", remoteHome);
          expect(homeTurn.turn?.admission.threadId).toBe(remoteHome);
          expect(homeTurn.task?.grants[0]?.destination.owner.executionTargetId).toBe(target);
          const rows =
            yield* sql`SELECT thread_id,project_id,workspace_execution_target_id FROM projection_threads WHERE thread_id IN (${threadId},${remoteHome}) ORDER BY thread_id`;
          expect(rows).toEqual([
            { thread_id: threadId, project_id: "home", workspace_execution_target_id: "local" },
            {
              thread_id: remoteHome,
              project_id: "remote-home",
              workspace_execution_target_id: callerTarget,
            },
          ]);
          expect(() => beginCodexDestination(context, native, homeTurn.turn!.admission)).toThrow();
          homeTurn.turn?.admission.revoke();
          expect(forbidden).not.toHaveBeenCalled();
        }).pipe(Effect.provide(layer)),
      );
      await expect(
        manager.startSession({
          ...input,
          threadId: remoteHome,
          workspaceExecutionTargetId: callerTarget,
        }),
      ).rejects.toThrow(/fresh local/);
    } finally {
      manager.stopSession(threadId);
      manager.stopSession(remoteHome);
      manager.stopSession(ThreadId.make("owned-remote"));
      vi.unstubAllEnvs();
      await remote.close();
      await rm(home, { recursive: true, force: true });
    }
  },
  60000,
);
