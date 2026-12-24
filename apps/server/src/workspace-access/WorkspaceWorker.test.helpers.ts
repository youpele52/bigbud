import { makeSystem } from "../orchestration-tools/ThreadOrchestrationTools.createThread.test.helpers.ts";
import { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  unrelatedId as threadId,
  otherProjectId,
  projectId,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import { TurnId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { ProviderEvent, ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { MemoryStore, type MemoryStoreShape } from "../learning/Services/MemoryStore.ts";
import { Effect, Option, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, vi } from "vitest";
import { CodexAppServerManager } from "../codex/codexAppServerManager.ts";
import {
  takeIsolatedHome,
  type CodexRemoteHome,
} from "../codex/codexAppServerManager.isolation.home.ts";
import * as isolation from "../codex/codexAppServerManager.isolation.ts";
import {
  beginCodexDestination,
  settleCodexDestination,
} from "../codex/codexAppServerManager.destination.ts";
import type {
  CodexAppServerStartSessionInput,
  CodexSessionContext,
} from "../codex/codexAppServerManager.types.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../orchestration-tools/codexThreadDynamicTools.specs.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import slots from "../persistence/Migrations/201_ThreadAssignmentSlots.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import { makeWorkspaceWorker } from "./WorkspaceWorker.ts";
import type { WorkspaceStart } from "./WorkspaceRequest.ts";

export const emptyProjectMemory: MemoryStoreShape = {
  read: ({ scope, projectId }) => Effect.succeed({ scope, projectId, content: "", updatedAt: "" }),
  write: () => Effect.die("unexpected"),
};
export const endpoint = "http://127.0.0.1:1234/v1";
const epoch = 5;
export const destination = Schema.decodeUnknownSync(WorkspaceDestination)({
  id: "target",
  revision: 1,
  owner: {
    backendId: "backend",
    executionTargetId: "local",
    hostIdentity: "host",
    accountIdentity: "account",
    platform: "darwin",
    bindingRevision: 1,
  },
  canonicalRoot: "/outside",
  rootIdentity: "root",
  scope: "file",
  suffix: ["file"],
  leafIdentity: "leaf",
});
export function input(
  text = "ask a worker to inspect /outside/file",
  commandId = "client-request",
): WorkspaceStart {
  const request = { threadId, messageId: "msg", commandId };
  const event = turnStartEvent({ ...request, sequence: 2 });
  if (event.type !== "thread.turn-start-requested") throw new Error("bad fixture");
  const start = {
    ...event,
    payload: { ...event.payload, runtimeMode: "approval-required" as const },
  };
  return {
    start,
    backendId: "backend",
    sessionEpoch: String(epoch),
    turnId: start.eventId,
    history: [messageEvent({ ...request, sequence: 1, text }), start],
  };
}
export const db = NodeSqliteClient.layerMemory();

// No host, executable, network, or provider. Exercise the real slot SQL, admission,
// destination handler, native acknowledgement and scoped read protocol.
function fakeManager() {
  const lifetimes = new WeakMap<CodexSessionContext, AbortSignal>();
  vi.spyOn(isolation, "isolatedLifetime").mockImplementation((context) => {
    if (!context) return undefined;
    if (!lifetimes.has(context)) lifetimes.set(context, new AbortController().signal);
    return lifetimes.get(context);
  });
  // The exact macOS launch the parent was spawned with; the worker reads its binary from it.
  const launch = {
    command: "/usr/bin/sandbox-exec",
    args: ["-D", "BIN=/fixture/codex", "-D", "STATE=/fixture/state", "-p", "(version 1)"].concat([
      "/fixture/codex",
      "app-server",
      "--stdio",
    ]),
    binary: "/fixture/codex",
  };
  const parent = {
    child: Object.assign(Object.create(ChildProcess.prototype), {
      spawnfile: launch.command,
      spawnargs: [launch.command, ...launch.args],
    }),
    session: {
      threadId,
      provider: "codex",
      status: "ready",
      runtimeMode: "approval-required",
      cwd: "/home",
      model: "gpt-test",
      sessionEpoch: epoch,
    },
  } as CodexSessionContext;
  vi.spyOn(isolation, "isolatedLaunch").mockImplementation((context) =>
    context === parent ? launch : undefined,
  );
  let child: CodexSessionContext;
  let home: CodexRemoteHome | undefined;
  vi.spyOn(isolation, "isolatedRemoteHome").mockImplementation((context) =>
    context === child ? home : undefined,
  );
  let config: CodexAppServerStartSessionInput;
  const qualified = vi
    .spyOn(isolation, "qualifiedCodexSession")
    .mockImplementation((id, n) =>
      id === threadId && n === epoch ? parent : child?.session.threadId === id ? child : undefined,
    );
  const start = vi
    .spyOn(CodexAppServerManager.prototype, "startSession")
    .mockImplementation(async (options) => {
      config = options;
      home = takeIsolatedHome(options);
      const session = {
        ...parent.session,
        cwd: options.cwd,
        providerRuntimeExecutionTargetId: options.providerRuntimeExecutionTargetId,
        workspaceExecutionTargetId: options.workspaceExecutionTargetId,
        executionTargetId: options.executionTargetId,
        model: options.model,
        threadId: options.threadId,
        sessionEpoch: 1,
        resumeCursor: { isolatedCodex: true, threadId: "native" },
      } as ProviderSession;
      child = { session, stopping: false } as CodexSessionContext;
      return session;
    });
  const stop = vi
    .spyOn(CodexAppServerManager.prototype, "stopSession")
    .mockImplementation(() => {});
  const send = vi
    .spyOn(CodexAppServerManager.prototype, "sendTurn")
    .mockImplementation(async function (this: CodexAppServerManager, options) {
      const token = options.destinationAdmission!;
      const turnId = TurnId.make("worker-turn");
      beginCodexDestination(child, "native", token);
      settleCodexDestination(child, token, turnId);
      const assignedId = /"destinationId":"([^"]+)"/u.exec(options.input ?? "")?.[1] ?? "target";
      const call = (tool: string, destinationId = assignedId) =>
        config.dynamicToolCallHandler!({
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool,
          requestId: 1,
          arguments: { destinationId },
          destinationAdmission: token,
        });
      expect(() => call("home_read")).toThrow();
      await expect(call("destination_read", "other")).rejects.toThrow();
      const result = await call("destination_read");
      expect(result.success).toBe(true);
      await expect(call("destination_read")).rejects.toThrow();
      if (config.dynamicTools?.some((t) => t.name === "destination_propose")) {
        const propose = (expected: string) =>
          config.dynamicToolCallHandler!({
            namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
            tool: "destination_propose",
            requestId: 2,
            arguments: { destinationId: assignedId, expected, replacement: "replacement" },
            destinationAdmission: token,
          });
        const text = result.contentItems[0];
        if (text?.type !== "inputText") throw new Error("Missing worker read.");
        await expect(propose(JSON.parse(text.text).version)).resolves.toMatchObject({
          success: true,
        });
        await expect(propose("invalid")).rejects.toThrow();
        expect(() => call("destination_create")).toThrow();
        expect(() => call("destination_edit")).toThrow();
      }
      const emit = (method: string, payload: unknown) =>
        this.emit("event", {
          kind: "notification",
          threadId: options.threadId,
          turnId,
          sessionEpoch: 1,
          method,
          payload,
        } as ProviderEvent);
      emit("item/completed", {
        threadId: "native",
        item: { type: "agentMessage", text: "verified report" },
      });
      emit("turn/completed", { threadId: "native", turn: { id: turnId, status: "completed" } });
      return { threadId: options.threadId, turnId };
    });
  return { qualified, start, stop, send };
}
export const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT,deleting_at TEXT,archived_at TEXT,pending_turn_start_json TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${threadId},${projectId},NULL,NULL,NULL,'{"messageId":"msg","requestedSequence":2}')`;
  yield* tasks;
  yield* slots;
  const access = makeWorkspaceTaskAccess(sql);
  const remoteRequest = vi.fn(
    async ({ type, value }: { type: string; value: Record<string, string> }) => {
      const read = type === "scopedReadRequest";
      const content = Buffer.from(read ? "test-data" : "");
      return {
        type: "scopedReadResponse",
        value: {
          requestId: value.requestId,
          bindingDigest: value.bindingDigest,
          handle: "a".repeat(64),
          content,
          sha256: read ? createHash("sha256").update(content).digest("hex") : "",
        },
      };
    },
  );
  const resolved = { status: "resolved", destination };
  const revalidate = vi.fn(() => Effect.succeed(resolved));
  // Unit fixtures without the real engine still require an acknowledged parent event.
  const receipts = new Map<string, OrchestrationEvent[]>();
  const reports = {
    readEventsByCommandId: (id) => Effect.succeed(receipts.get(id) ?? []),
    dispatch: (command) =>
      Effect.sync(() => {
        if (command.type !== "thread.activity.append")
          throw new Error("Unexpected non-report command");
        receipts.set(command.commandId, [
          {
            type: "thread.activity-appended",
            commandId: command.commandId,
            aggregateId: command.threadId,
            payload: { threadId: command.threadId, activity: command.activity },
          } as OrchestrationEvent,
        ]);
        return { sequence: receipts.size };
      }),
  } satisfies Pick<OrchestrationEngineShape, "readEventsByCommandId" | "dispatch">;
  const services = {
    engine: Option.getOrElse(yield* Effect.serviceOption(OrchestrationEngineService), () => ({
      ...makeSystem().engine,
      ...reports,
    })),
    memory: Option.getOrElse(yield* Effect.serviceOption(MemoryStore), () => emptyProjectMemory),
    access,
    agent: {
      agentEpoch: "local",
      getConnection: async () => ({ supportsCapability: () => true, request: remoteRequest }),
    } as never,
    resolver: {
      localOwner: destination.owner,
      resolveProjectAlias: (name: string) =>
        Effect.succeed(
          name === "Target"
            ? {
                request: { projectId: otherProjectId },
                destination: {
                  ...destination,
                  scope: "subtree",
                  projectId: otherProjectId,
                  suffix: [],
                },
              }
            : null,
        ),
      resolve: (request: { file?: { relative: string } }) =>
        Effect.succeed(
          request.file?.relative === "main.ts"
            ? {
                ...resolved,
                destination: { ...destination, projectId: otherProjectId, suffix: ["main.ts"] },
              }
            : resolved,
        ),
      revalidate,
    } as never,
  };
  const setup = makeWorkspaceWorker(services);
  const worker = yield* setup;
  const coordinate = (request: WorkspaceStart) =>
    makeWorkspaceTurnCoordinator({
      ...services,
      worker,
      events: { readThreadRecentUserTurnEvents: () => Effect.succeed(request.history) },
    })
      .prepare({
        threadId,
        messageId: request.start.payload.messageId,
        sequence: request.start.sequence,
        sessionEpoch: epoch,
      })
      .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
  const prepare = (request = input()) =>
    worker
      .prepare(request)
      .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
  return {
    sql,
    access,
    remoteRequest,
    setup,
    prepare,
    revalidate,
    coordinate,
    services,
    ...fakeManager(),
  };
});
