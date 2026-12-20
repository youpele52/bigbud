import { start, images } from "./WorkspaceLinuxOwners.fixture.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import { once } from "node:events";
import { loopback } from "./WorkspaceWorker.loopback.fixture.ts";
import { dirname, join } from "node:path";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { CommandId, MessageId, ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it, vi } from "vitest";
import {
  createCommands,
  createRuntime,
  engineFor,
  withDatabase,
} from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { getOrchestrationThread } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionCatalogQueryLive } from "../orchestration/Layers/ProjectionCatalogQuery.ts";
import { ProjectionCatalogQuery } from "../orchestration/Services/ProjectionCatalogQuery.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { ProjectionProjectRepository } from "../persistence/Services/ProjectionProjects.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { CodexAppServerManager } from "../codex/codexAppServerManager.ts";
import { runCodexParent } from "./WorkspaceWorker.codex.fixture.ts";
import {
  privateParents,
  privateModel,
  runPrivateParent,
  workerSettings,
} from "./WorkspaceWorker.private.fixture.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceWorker } from "./WorkspaceWorker.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";

import { workspaceProposals } from "./WorkspaceProposal.ts";

const remoteId = "ssh:host=fixture&transport=agent";
const recipientId = ThreadId.make("12345678-9abc-4def-8123-456789abcdef");
const recipientCase = ProjectId.make("existing-recipient");
const projectRecipientCase = ProjectId.make("project-recipient");
const worktreeCase = ProjectId.make("existing-worktree-recipient");
const remoteCase = ProjectId.make("from-local-to-linux");
const callerId = "ssh:host=caller&transport=agent";
const remoteHome = ProjectId.make("linux-caller");
const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const threadId = ThreadId.make("project-assignment-origin");
const targetId = ProjectId.make("editor-project");
const modelSelection = { provider: "codex" as const, model: "gpt-5.5" };

const parents = (linux: boolean) =>
  privateParents.flatMap((provider) =>
    (linux ? ["confirmed"] : ["confirmed", "draft", "generic", "disabled", "foreign-model"]).map(
      (policy) => ({
        provider,
        policy,
        home: recipientCase,
        direct: false,
        linux,
      }),
    ),
  );
it
  .runIf(!!cli && !!binaryPath && process.platform === "darwin" && process.arch === "arm64")
  .each([
    ...parents(false),
    { home: BUILT_IN_CHATS_PROJECT_ID, direct: false, linux: false },
    { home: recipientCase, direct: false, linux: false },
    { home: projectRecipientCase, direct: false, linux: false },
    { home: worktreeCase, direct: false, linux: false },
    { home: ProjectId.make("project-a"), direct: false, linux: false },
    { home: BUILT_IN_CHATS_PROJECT_ID, direct: true, linux: false },
    { home: ProjectId.make("project-a"), direct: true, linux: false },
    ...(process.env.BIGBUD_TEST_SCOPED_LINUX_EDITOR && images?.length === 2
      ? [
          ...parents(true),
          { home: remoteCase, direct: false, linux: true },
          { home: recipientCase, direct: false, linux: true },
          { home: projectRecipientCase, direct: false, linux: true },
          { home: remoteHome, direct: true, linux: true },
          { home: remoteHome, direct: true, linux: false },
          { home: remoteHome, direct: false, linux: true },
          { home: remoteHome, direct: false, linux: false },
        ]
      : []),
  ])(
  "project proposal from $home, direct=$direct, Linux target=$linux, parent=$provider, policy=$policy",
  async (scenario) => {
    const { home, direct, linux } = scenario;
    const parent = "provider" in scenario ? (scenario as ReturnType<typeof parents>[number]) : null;
    await withDatabase("workspace-worker-", async (path) => {
      const root = await realpath(dirname(path));
      const worktreePath = home === worktreeCase ? join(root, "recipient-checkout") : null;
      const exact = home === recipientCase || !!worktreePath;
      const recipient = exact || home === projectRecipientCase;
      const fromLinux = home === remoteHome;
      const cwd = fromLinux ? "/fixture" : join(root, "caller");
      const location = fromLinux
        ? {
            workspaceExecutionTargetId: callerId,
            providerRuntimeExecutionTargetId: "local",
            executionTargetId: callerId,
          }
        : {};
      const project = linux ? "/fixture" : join(root, "target");
      if (!fromLinux) await mkdir(cwd);
      if (!linux) await mkdir(project);
      if (worktreePath) {
        await mkdir(worktreePath);
        await writeFile(join(project, "editor.ts"), "unrelated default checkout");
      }
      const file = join(worktreePath ?? project, "editor.ts");
      if (!linux) await writeFile(file, "export const fixed = false;");
      if (!fromLinux) await writeFile(join(cwd, "editor.ts"), "unrelated caller content");
      const runtime = createRuntime(path);
      const manager = new CodexAppServerManager();
      const connection = RemoteAgentConnection.local({ binaryPath: binaryPath! });
      const remote = linux ? await start(images![0]!, remoteId) : null;
      const caller = fromLinux ? await start(images![1]!, callerId) : null;
      const current = (id: string) =>
        id === remoteId
          ? (remote ?? undefined)
          : id === callerId
            ? (caller ?? undefined)
            : undefined;
      const { server, inputs, results } = loopback(exact);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("loopback");
        if (!parent) vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", threadId);
        vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", `http://127.0.0.1:${address.port}/v1`);
        const engine = await engineFor(runtime);
        for (const command of [
          ...createCommands(home, [threadId]),
          ...createCommands(targetId, recipient ? [recipientId] : []),
        ]) {
          if (command.type === "project.create") {
            if (command.projectId === BUILT_IN_CHATS_PROJECT_ID) continue;
            await runtime.runPromise(
              engine.dispatch({
                ...command,
                ...(command.projectId === home ? location : {}),
                title: command.projectId === home && !(fromLinux && direct) ? "Origin" : "Target",
                workspaceRoot: command.projectId === home ? cwd : project,
                ...(linux && command.projectId === targetId
                  ? {
                      providerRuntimeExecutionTargetId: "local",
                      workspaceExecutionTargetId: remoteId,
                    }
                  : {}),
                defaultModelSelection: modelSelection,
              }),
            );
          } else if (command.type === "thread.create")
            await runtime.runPromise(
              engine.dispatch({
                ...command,
                ...(command.threadId === recipientId && worktreePath
                  ? { worktreePath, branch: "feature" }
                  : {}),
                ...(command.threadId === recipientId && linux
                  ? {
                      workspaceExecutionTargetId: remoteId,
                      providerRuntimeExecutionTargetId: "local",
                    }
                  : location),
                runtimeMode: "approval-required",
                modelSelection:
                  parent && (command.threadId === threadId || parent.policy === "foreign-model")
                    ? privateModel(parent.provider)
                    : modelSelection,
              }),
            );
        }
        const messageId = MessageId.make("explicit");
        await runtime.runPromise(
          engine.dispatch({
            type: "thread.turn.start",
            commandId: CommandId.make("user-project-assignment"),
            threadId,
            message: {
              messageId,
              text:
                parent?.policy === "generic"
                  ? "Ask a worker to fix editor.ts in Target to correct spelling"
                  : home === projectRecipientCase
                    ? `Ask thread ${recipientId} to fix the editor in Target${linux ? " on fixture" : ""}`
                    : recipient
                      ? `Ask thread ${recipientId} to fix editor.ts in ${worktreePath ? `worktree "${worktreePath}" in ` : ""}Target${linux ? " on fixture" : ""} to correct spelling`
                      : direct
                        ? `fix the editor in Target on ${linux ? "fixture" : "this computer"}`
                        : linux
                          ? "Create a thread in Target on fixture to fix the editor"
                          : "Create a thread in Target to fix the editor",
              role: "user",
              attachments: [],
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            createdAt: new Date().toISOString(),
          }),
        );
        const { agentEpoch } = await connection.handshake();
        await runtime.runPromise(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const access = makeWorkspaceTaskAccess(sql);
            const resolver = makeWorkspaceDestinationResolver({
              local: {
                backendId: "backend",
                executionTargetId: "local",
                hostIdentity: "host",
                accountIdentity: "account",
                platform: "darwin",
                bindingRevision: 1,
              },
              lookupRemote: (selector) => {
                const owner = current(
                  "alias" in selector
                    ? selector.alias === "fixture"
                      ? remoteId
                      : selector.alias === "caller"
                        ? callerId
                        : ""
                    : selector.executionTargetId,
                )?.owner;
                return Effect.succeed(owner ? [owner] : []);
              },
              currentRemote: current,
              inspectRemote: (probe) => {
                const connectionId = probe.owner.executionTargetId;
                const channel = current(connectionId);
                return channel
                  ? workspaceRemoteMetadata.inspect(
                      {
                        ...channel,
                        connectionId,
                        current: () => true,
                        check: () => Effect.succeed(undefined),
                      },
                      probe,
                    )
                  : Effect.die("remote");
              },
              projects: yield* ProjectionProjectRepository,
              catalog: yield* ProjectionCatalogQuery,
            });
            const agent = {
              agentEpoch,
              getConnection: async () => {
                if (linux) throw new Error("local fallback");
                return connection;
              },
              getWorkspaceClient: async () => {
                throw new Error("no fallback");
              },
            };
            const memory = {
              read: ({
                projectId,
                scope,
              }: {
                projectId: ProjectId | null;
                scope: "project" | "global" | "user";
              }) => Effect.succeed({ projectId, scope, content: "", updatedAt: "" }),
            };
            const worker = yield* makeWorkspaceWorker({
              agent,
              engine,
              access,
              resolver,
              memory,
            }).pipe(Effect.provide(workerSettings(parent?.policy !== "disabled")));
            const coordinator = makeWorkspaceTurnCoordinator({
              access,
              resolver,
              events: yield* OrchestrationEventStore,
              agent,
              sql,
              worker,
              memory,
            });
            const thread = yield* getOrchestrationThread(engine, threadId, "history");
            if (!thread) throw new Error("thread");
            const prepared = parent
              ? yield* runPrivateParent(
                  parent.provider,
                  coordinator,
                  thread,
                  recipientId,
                  cwd,
                  parent.policy,
                )
              : yield* runCodexParent(
                  coordinator,
                  thread,
                  manager,
                  cwd,
                  location,
                  direct,
                  modelSelection,
                );
            if (parent && parent.policy !== "confirmed") {
              expect(inputs).toHaveLength(0);
              return;
            }
            if (!direct)
              expect(prepared?.notice, JSON.stringify(results)).toContain(
                "Proposed editor correction",
              );
            expect(inputs).toHaveLength(exact ? 3 : 5);
            expect(inputs[0]).toContain(exact ? "correct spelling" : "fix the editor");
            if (recipient) {
              const existing = yield* getOrchestrationThread(engine, recipientId, "history");
              expect(
                existing?.activities.filter((a) => a.kind === "workspace.worker.recipient-report"),
              ).toHaveLength(1);
              expect(existing?.messages).toEqual([]);
              expect(existing?.session).toBeNull();
              expect(existing?.worktreePath).toBe(worktreePath);
              if (worktreePath) expect(existing?.branch).toBe("feature");
              expect(inputs[0]).not.toContain(recipientId);
            }
            if (!direct)
              expect(JSON.stringify(JSON.parse(inputs[0]!).tools)).not.toMatch(
                /home_read|destination_create|destination_copy|destination_edit|create_thread/,
              );
            if (!exact) expect(results.at(-1)).toContain('"valid":true');
            const active = yield* access.findOpen({ backendId: "backend", threadId });
            expect(workspaceProposals(access, active!.task)).toMatchObject([
              { path: file, replacement: "export const fixed: boolean = true;" },
            ]);
            const children =
              yield* sql`SELECT project_id FROM projection_threads WHERE thread_id<>${threadId}`;
            expect(children).toEqual(direct ? [] : [{ project_id: targetId }]);
            if (linux && !direct)
              expect(
                yield* sql`SELECT workspace_execution_target_id FROM projection_threads WHERE thread_id<>${threadId}`,
              ).toEqual([{ workspace_execution_target_id: remoteId }]);
            expect((yield* getOrchestrationThread(engine, threadId))?.projectId).toBe(home);

            yield* access.revoke(active!.task);
            expect(workspaceProposals(access, active!.task)).toHaveLength(0);
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                ProjectionProjectRepositoryLive,
                ProjectionCatalogQueryLive,
                OrchestrationEventStoreLive,
              ),
            ),
          ),
        );
        if (!linux) expect(await readFile(file, "utf8")).toBe("export const fixed = false;");
        if (worktreePath)
          expect(await readFile(join(project, "editor.ts"), "utf8")).toBe(
            "unrelated default checkout",
          );
        if (!fromLinux)
          expect(await readFile(join(cwd, "editor.ts"), "utf8")).toBe("unrelated caller content");
      } finally {
        vi.unstubAllEnvs();
        manager.stopSession(threadId);
        await connection.closeConfirmed();
        await remote?.connection.closeConfirmed();
        await caller?.connection.closeConfirmed();
        server.closeAllConnections();
        server.close();
        await runtime.dispose();
      }
    });
  },
);
