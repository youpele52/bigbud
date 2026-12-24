import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@bigbud/contracts";
import type {
  CopilotClientOptions,
  CopilotSession,
  CreateSessionOptions,
  ResumeSessionOptions,
  SessionEvent,
} from "@microsoft/copilot-sdk";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { vi } from "vitest";

import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { setThreadOrchestrationToolDispatcher } from "../../../orchestration-tools/ThreadOrchestrationToolDispatcher.ts";
import { CopilotAdapter } from "../../Services/Copilot/Adapter.ts";
import { makeCopilotAdapterLive } from "./Adapter.ts";

class FakeCopilotSession {
  private readonly handlers = new Set<(event: SessionEvent) => void>();
  constructor(
    public readonly sessionId: string,
    readonly config: CreateSessionOptions | ResumeSessionOptions,
  ) {}

  on(handler: (event: SessionEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  emit(event: SessionEvent): void {
    for (const handler of this.handlers) handler(event);
  }

  async send(): Promise<void> {}
  async setModel(): Promise<void> {}
  async abort(): Promise<void> {}
  async disconnect(): Promise<void> {}
}

class FakeCopilotClient {
  public latestSession: FakeCopilotSession | undefined;
  public readonly createSessionCalls: CreateSessionOptions[] = [];
  public readonly resumeSessionCalls: Array<{
    readonly sessionId: string;
    readonly config?: ResumeSessionOptions;
  }> = [];
  public stopped = false;

  async createSession(config: CreateSessionOptions): Promise<CopilotSession> {
    this.createSessionCalls.push(config);
    this.latestSession = new FakeCopilotSession("copilot-session-1", config);
    return this.latestSession as unknown as CopilotSession;
  }

  async resumeSession(sessionId: string, config?: ResumeSessionOptions): Promise<CopilotSession> {
    this.resumeSessionCalls.push(config ? { sessionId, config } : { sessionId });
    this.latestSession = new FakeCopilotSession(
      sessionId,
      config ?? { permissions: { onRequest: async () => ({ kind: "reject" }) } },
    );
    return this.latestSession as unknown as CopilotSession;
  }

  async stop(): Promise<Error[]> {
    this.stopped = true;
    return [];
  }

  async forceStop(): Promise<void> {
    this.stopped = true;
  }
}

const THREAD_ID = ThreadId.make("thread-copilot-remote");

describe("CopilotAdapter remote workspace sessions", () => {
  it.effect("fails before creating Copilot when remote workspace readiness times out", () => {
    const clientFactory = vi.fn(() => new FakeCopilotClient() as never);
    const layer = makeCopilotAdapterLive({
      clientFactory,
      remoteWorkspaceReadinessProbe: async () => {
        throw new Error("remote workspace readiness timed out");
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/copilot-readiness-test", "/tmp")),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* CopilotAdapter;
      const result = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: "copilot",
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: "ssh:host=devbox&user=root&port=22",
          cwd: "/srv/project",
          runtimeMode: "approval-required",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(clientFactory.mock.calls.length, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("starts remote workspace sessions locally with a remote session-fs bridge", () => {
    const client = new FakeCopilotClient();
    // A real executable keeps the configured path ahead of any managed runtime on the host.
    const customBinaryDir = mkdtempSync(path.join(tmpdir(), "copilot-custom-"));
    const customBinaryPath = path.join(customBinaryDir, "copilot");
    writeFileSync(customBinaryPath, "#!/bin/sh\n", { mode: 0o755 });
    let createdClientOptions: CopilotClientOptions | undefined;
    const layer = makeCopilotAdapterLive({
      remoteWorkspaceReadinessProbe: async () => ({ os: "linux", architecture: "x86_64" }),
      clientFactory: (options: CopilotClientOptions) => {
        createdClientOptions = options;
        return client as unknown as import("@microsoft/copilot-sdk").CopilotClient;
      },
    }).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/copilot-adapter-test", "/tmp")),
      Layer.provideMerge(
        ServerSettingsService.layerTest({
          providers: {
            copilot: {
              binaryPath: customBinaryPath,
            },
          },
        }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      setThreadOrchestrationToolDispatcher({
        rename: () => Effect.succeed({ title: "Renamed" }),
        archive: () => Effect.succeed({ archived: true as const }),
        getStatus: () =>
          Effect.succeed({
            threadId: THREAD_ID,
            title: "Thread",
            workflowStatus: "idle",
            isAgentActive: false,
            isWorkflowComplete: false,
            sessionStatus: null,
            latestTurnState: null,
            latestTurnCompletedAt: null,
            hasPendingApprovals: false,
            hasPendingUserInput: false,
            hasActionableProposedPlan: false,
            lastAssistantExcerpt: null,
            updatedAt: new Date().toISOString(),
          }),
        listPinned: () => Effect.succeed({ count: 0, limit: 5, remaining: 5, threads: [] }),
        setPinned: ({ threadId, pinned }) =>
          Effect.succeed({ threadId, pinned, pinnedAt: null, count: 0, limit: 5, remaining: 5 }),
        computerUse: () =>
          Effect.succeed({
            surface: "browser",
            action: "capture",
            summary: "Captured the current page at about:blank.",
            page: { url: "about:blank", title: "" },
          }),
        browser: () => Effect.succeed({ action: "capture", summary: "Captured browser." }),
      });

      const adapter = yield* CopilotAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: "copilot",
        executionTargetId: "ssh:host=devbox&user=root&port=22",
        modelSelection: {
          provider: "copilot",
          model: "gpt-5",
          options: { reasoningEffort: "high" },
        },
        cwd: "/srv/project",
        runtimeMode: "approval-required",
      });

      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "Lifecycle contract",
        attachments: [],
      });
      client.latestSession?.emit({
        type: "assistant.turn_start",
        data: { turnId: turn.turnId },
      } as unknown as SessionEvent);
      yield* Effect.yieldNow;
      assert.equal((yield* adapter.listSessions())[0]?.activeTurnId, turn.turnId);
      client.latestSession?.emit({ type: "session.idle", data: {} } as SessionEvent);
      yield* Effect.yieldNow;
      assert.equal((yield* adapter.listSessions())[0]?.activeTurnId, undefined);

      assert.equal(session.providerRuntimeExecutionTargetId, "local");
      assert.equal(session.workspaceExecutionTargetId, "ssh:host=devbox&user=root&port=22");
      assert.equal(session.cwd, "/srv/project");

      const createdConfig = client.createSessionCalls.at(-1);
      assert.equal(!!createdConfig, true);
      if (!createdConfig) {
        return;
      }

      const runtime = createdClientOptions?.runtime;
      assert.equal(runtime?.kind, "spawned-stdio");
      if (runtime?.kind !== "spawned-stdio") {
        return;
      }
      assert.equal(createdClientOptions?.mode, "coding-agent");
      assert.equal(createdConfig.inference?.reasoningEffort, "high");
      assert.equal(createdConfig.workingDirectory, runtime.workingDirectory);
      assert.notEqual(createdConfig.workingDirectory, "/srv/project");
      assert.equal(
        Array.isArray(createdConfig.tools?.excludedTools) &&
          createdConfig.tools.excludedTools.includes("read_bash"),
        true,
      );
      assert.equal(createdConfig.systemMessage?.content?.includes("remote workspace mode"), true);
      assert.equal(createdConfig.systemMessage?.content?.includes("/srv/project"), true);
      assert.equal(createdConfig.systemMessage?.content?.includes("update_plan"), true);
      assert.equal(
        createdConfig.systemMessage?.content?.includes("Do not wait until the end of the turn."),
        true,
      );
      assert.equal(
        createdConfig.tools?.definitions?.some((tool) => tool.name === "bash"),
        true,
      );
      assert.equal(
        createdConfig.tools?.definitions?.some((tool) => tool.name === "computer_use"),
        true,
      );
      assert.equal(!!createdConfig.state?.createSessionFsProvider, true);

      assert.equal(!!createdClientOptions?.sessionFs, true);
      assert.equal(createdClientOptions?.sessionFs?.initialCwd, "/srv/project");
      assert.equal(createdClientOptions?.sessionFs?.conventions, "posix");
      assert.equal(runtime.path, customBinaryPath);

      const syntheticCwd = runtime.workingDirectory;
      assert.equal(typeof syntheticCwd, "string");
      if (!syntheticCwd) {
        return;
      }

      assert.equal(existsSync(syntheticCwd), true);
      assert.equal(existsSync(path.join(syntheticCwd, ".bigbud/session-state")), true);

      yield* adapter.stopSession(THREAD_ID);
      assert.equal(client.stopped, true);
      assert.equal(existsSync(syntheticCwd), false);
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(Effect.sync(() => rmSync(customBinaryDir, { recursive: true, force: true }))),
    );
  });

  it.effect(
    "binds orchestration tool handlers to the correct thread for concurrent sessions",
    () => {
      const client = new FakeCopilotClient();
      const renameCalls: string[] = [];
      const pinnedCalls: string[] = [];
      const layer = makeCopilotAdapterLive({
        clientFactory: () => client as unknown as import("@microsoft/copilot-sdk").CopilotClient,
      }).pipe(
        Layer.provideMerge(ServerConfig.layerTest("/tmp/copilot-adapter-test", "/tmp")),
        Layer.provideMerge(ServerSettingsService.layerTest()),
        Layer.provideMerge(NodeServices.layer),
      );

      return Effect.gen(function* () {
        setThreadOrchestrationToolDispatcher({
          rename: ({ threadId, title }) => {
            renameCalls.push(`${threadId}:${title}`);
            return Effect.succeed({ title });
          },
          archive: () => Effect.succeed({ archived: true as const }),
          getStatus: ({ threadId }) =>
            Effect.succeed({
              threadId,
              title: "Thread",
              workflowStatus: "idle",
              isAgentActive: false,
              isWorkflowComplete: false,
              sessionStatus: null,
              latestTurnState: null,
              latestTurnCompletedAt: null,
              hasPendingApprovals: false,
              hasPendingUserInput: false,
              hasActionableProposedPlan: false,
              lastAssistantExcerpt: null,
              updatedAt: new Date().toISOString(),
            }),
          listPinned: ({ callerThreadId }) => {
            pinnedCalls.push(`${callerThreadId}:list`);
            return Effect.succeed({ count: 0, limit: 5, remaining: 5, threads: [] });
          },
          setPinned: ({ callerThreadId, threadId, pinned }) => {
            pinnedCalls.push(`${callerThreadId}:${threadId}:${pinned}`);
            return Effect.succeed({
              threadId,
              pinned,
              pinnedAt: null,
              count: 0,
              limit: 5,
              remaining: 5,
            });
          },
          computerUse: () =>
            Effect.succeed({
              surface: "browser",
              action: "capture",
              summary: "Captured the current page at about:blank.",
              page: { url: "about:blank", title: "" },
            }),
          browser: () => Effect.succeed({ action: "capture", summary: "Captured browser." }),
        });

        const adapter = yield* CopilotAdapter;
        const threadA = ThreadId.make("thread-copilot-audit-a");
        const threadB = ThreadId.make("thread-copilot-audit-b");
        yield* adapter.startSession({
          threadId: threadA,
          provider: "copilot",
          cwd: "/tmp/copilot-project-a",
          runtimeMode: "approval-required",
        });
        yield* adapter.startSession({
          threadId: threadB,
          provider: "copilot",
          cwd: "/tmp/copilot-project-b",
          runtimeMode: "approval-required",
        });

        const configA = client.createSessionCalls[0];
        const configB = client.createSessionCalls[1];
        assert.equal(!!configA && !!configB, true);
        const renameToolA = configA?.tools?.definitions?.find(
          (tool) => tool.name === "rename_thread",
        );
        const renameToolB = configB?.tools?.definitions?.find(
          (tool) => tool.name === "rename_thread",
        );
        const listPinnedToolA = configA?.tools?.definitions?.find(
          (tool) => tool.name === "list_pinned_threads",
        );
        const pinToolA = configA?.tools?.definitions?.find((tool) => tool.name === "pin_thread");
        assert.equal(!!renameToolA && !!renameToolB, true);
        assert.equal(!!listPinnedToolA && !!pinToolA, true);
        assert.equal(typeof renameToolA?.handler, "function");
        assert.equal(typeof renameToolB?.handler, "function");
        if (
          renameToolA === undefined ||
          renameToolB === undefined ||
          listPinnedToolA === undefined ||
          pinToolA === undefined ||
          typeof renameToolA.handler !== "function" ||
          typeof renameToolB.handler !== "function" ||
          typeof listPinnedToolA.handler !== "function" ||
          typeof pinToolA.handler !== "function"
        ) {
          return;
        }
        const renameToolAHandler = renameToolA.handler;
        const renameToolBHandler = renameToolB.handler;
        const listPinnedToolAHandler = listPinnedToolA.handler;
        const pinToolAHandler = pinToolA.handler;

        yield* Effect.promise(async () => {
          await renameToolAHandler({ title: "Thread A title" }, {} as never);
          await renameToolBHandler({ title: "Thread B title" }, {} as never);
          await listPinnedToolAHandler({}, {} as never);
          await pinToolAHandler({ threadId: "thread-target" }, {} as never);
        });

        assert.deepEqual(renameCalls, [
          "thread-copilot-audit-a:Thread A title",
          "thread-copilot-audit-b:Thread B title",
        ]);
        assert.deepEqual(pinnedCalls, [
          "thread-copilot-audit-a:list",
          "thread-copilot-audit-a:thread-target:true",
        ]);
      }).pipe(Effect.provide(layer));
    },
  );
});
