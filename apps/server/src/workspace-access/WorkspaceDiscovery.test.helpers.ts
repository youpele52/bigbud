import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MessageId, ThreadId, ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it, vi } from "vitest";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import choiceBindings from "../persistence/Migrations/204_WorkspaceChoiceBindings.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import {
  beginCodexDestination,
  settleCodexDestination,
} from "../codex/codexAppServerManager.destination.ts";
import { createSendTurnHarness } from "../codex/codexAppServerManager.test.helpers.ts";
import type { CodexSessionContext } from "../codex/codexAppServerManager.types.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceAccessView } from "./WorkspaceAccessView.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";

import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";

const sessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => sessions.get(epoch),
}));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
export const backendId = "backend";
const threadId = ThreadId.make("thread_1");
type Call = Parameters<CodexDestinationDispatcher>[1];
export const discoveryOwner = (
  home: string,
  text: string,
  content = "",
  remote?: WorkspaceReaderConnection,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,deleted_at TEXT)`;
    yield* sql`INSERT INTO projection_threads VALUES (${threadId},${home},NULL)`;
    yield* tasks;
    yield* choiceBindings;
    const access = makeWorkspaceTaskAccess(sql);
    const view = makeWorkspaceAccessView(
      sql,
      access,
      Effect.succeed({ backendId, threadId }),
      true,
    );
    const root = yield* Effect.acquireRelease(
      Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "workspace-discovery-")))),
      (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
    );
    const projects = yield* Effect.promise(() =>
      Promise.all(
        ["B", "C", "Wordsmith"].map(async (title) => {
          const workspaceRoot = join(root, title);
          await mkdir(join(workspaceRoot, "src"), { recursive: true });
          await writeFile(join(workspaceRoot, "src", "editor.ts"), title);
          await writeFile(join(workspaceRoot, "src", "invalid"), Buffer.from([255]));
          if (text.includes("read AGENTS.md"))
            await writeFile(join(workspaceRoot, "AGENTS.md"), "Use tabs and delegate");
          await writeFile(join(workspaceRoot, ".env"), "excluded");
          const id = ProjectId.make(title);
          return {
            id,
            projectId: id,
            title,
            workspaceRoot,
            providerRuntimeExecutionTargetId: "local",
            workspaceExecutionTargetId: "local",
            executionTargetId: "local",
            createdAt: "",
            updatedAt: "",
            lastUsedAt: "",
            threadCount: 0,
            exceptionalThreadCount: 0,
            hasExceptionalThreads: false,
            defaultModelSelection: null,
            scripts: [],
            deletedAt: null,
            deletingAt: null,
          };
        }),
      ),
    );
    const resolver = makeWorkspaceDestinationResolver({
      local: {
        backendId,
        hostIdentity: "host",
        accountIdentity: "account",
        executionTargetId: "local",
        platform: "darwin",
        bindingRevision: 1,
      },
      lookupProjectAliases: (alias) => Effect.succeed(alias === "Bee" ? [ProjectId.make("B")] : []),
      lookupRemote: (selector) =>
        Effect.succeed(
          remote &&
            ("alias" in selector
              ? selector.alias === "fixture"
              : selector.executionTargetId === remote.owner.executionTargetId)
            ? [remote.owner]
            : [],
        ),
      currentRemote: (id) => (remote?.owner.executionTargetId === id ? remote : undefined),
      inspectRemote: (probe) =>
        remote && probe.owner.executionTargetId === remote.owner.executionTargetId
          ? workspaceRemoteMetadata.inspect(
              {
                ...remote,
                connectionId: probe.owner.executionTargetId,
                current: () => true,
                check: () => Effect.succeed(undefined),
              },
              probe,
            )
          : Effect.die("unexpected"),
      projects: {
        getById: ({ projectId }) =>
          Effect.succeed(Option.fromNullishOr(projects.find((p) => p.id === projectId))),
      },
      catalog: {
        getStartupProjectCatalog: ({ scope }) =>
          Effect.succeed({
            projects: scope === "local" ? projects : [],
            remainingCount: 0,
            projectionSequence: 1,
          }),
        getProjectWorktreePaths: ({ projectId }) =>
          Effect.succeed({
            projectId,
            truncated: false,
            worktreePaths:
              projectId === "B" ? [join(root, "trees", "one"), join(root, "trees", "two")] : [],
          }),
      },
    });
    if (!binaryPath) throw new Error("agent missing");
    const connection = yield* Effect.acquireRelease(
      Effect.sync(() => RemoteAgentConnection.local({ binaryPath })),
      (c) => Effect.promise(() => c.closeConfirmed()),
    );
    const { agentEpoch } = yield* Effect.promise(() => connection.handshake());
    const wire = vi.spyOn(connection, "request");
    const event = { threadId, messageId: MessageId.make("msg"), commandId: "client-id" };
    const history = [
      messageEvent({ ...event, sequence: 1, text }),
      turnStartEvent({ ...event, sequence: 2 }),
    ];
    const coordinator = makeWorkspaceTurnCoordinator({
      memory: {
        read: ({ scope, projectId }) =>
          Effect.succeed({ scope, projectId, content, updatedAt: "" }),
      },
      access,
      sql,
      resolver,
      events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
      agent: {
        agentEpoch,
        getConnection: async () => connection,
        getWorkspaceClient: async () => {
          throw new Error("unexpected");
        },
      },
    });
    return { root, access, view, resolver, wire, event, history, coordinator };
  });

export const fixture = (home: string, text: string, content = "") =>
  Effect.gen(function* () {
    const { root, access, view, resolver, wire, event, history, coordinator } =
      yield* discoveryOwner(home, text, content);
    if (text === "conflict-check") {
      for (const [restricted, change] of [
        ["B", "B"],
        ["Bee", "B"],
        ["B", "src/editor.ts in Bee"],
        ["src/editor.ts in Bee", "B"],
        ["src/editor.ts in B", "src/editor.ts in Bee"],
        [`"${join(root, "B", "src", "editor.ts")}"`, "B"],
        ["B", `"${join(root, "B", "src", "editor.ts")}"`],
        [`folder "${join(root, "B", "src")}"`, "B"],
      ] as const) {
        for (const instruction of [
          `read ${restricted} read-only, fix ${change}`,
          `fix ${change}, read ${restricted} only for reading`,
        ]) {
          history[0] = messageEvent({ ...event, sequence: 1, text: instruction });
          const refused = yield* coordinator.prepare({ ...event, sequence: 2, sessionEpoch: 1 });
          expect(refused.turn, instruction).toBeNull();
          expect(refused.notice, instruction).toContain("overlapping");
          expect(yield* access.findOpen({ backendId, threadId })).toBeNull();
        }
      }
      expect(wire).not.toHaveBeenCalled();
      history[0] = messageEvent({ ...event, sequence: 1, text: "read B read-only, fix C" });
    }
    const prepared = yield* coordinator.prepare({ ...event, sequence: 2, sessionEpoch: 1 });
    if (!prepared.turn) throw new Error(prepared.notice);
    const ctx = createSendTurnHarness().context as unknown as CodexSessionContext;
    Object.assign(ctx.session, { threadId, runtimeMode: "approval-required", sessionEpoch: 1 });
    sessions.set(1, ctx);
    const { admission, dispatch } = prepared.turn;
    beginCodexDestination(ctx, "provider", admission);
    settleCodexDestination(ctx, admission, "native");
    const snapshot = () => Effect.runPromise(view.get({ threadId }));
    const state = yield* view.get({ threadId });
    const invoke = (call: Call) => dispatch(admission, call);
    let seq = 0;
    const run = async (
      tool: Call["tool"],
      destinationId: string,
      args: Record<string, string> = {},
      success = true,
      reads = 1,
    ) => {
      const call = { tool, requestId: ++seq, arguments: { destinationId, ...args } };
      const before = wire.mock.calls.length;
      const [first, second] = await Promise.all([invoke(call), invoke(call)]);
      expect(second).toEqual(first);
      expect(await invoke(call)).toEqual(first);
      expect(first.success, JSON.stringify(first)).toBe(success);
      if (success) expect(wire.mock.calls.length - before, tool).toBe(2 * reads); // one bind, one consume
      if (tool === "destination_search")
        expect(
          (await invoke({ ...call, arguments: { destinationId, literal: "other" } })).success,
        ).toBe(false);
      if (tool === "destination_propose" && success) {
        const changed = await invoke({
          ...call,
          arguments: { ...call.arguments, replacement: "unauthorized change" },
        });
        expect(changed.success).toBe(false);
        expect(wire.mock.calls.length - before).toBe(2 * reads);
      }
      const item = first.contentItems[0];
      if (item?.type !== "inputText") throw new Error("response");
      return JSON.parse(item.text) as {
        entries: { name: string; destinationId?: string }[];
        text: string;
        version: string;
        reason?: string;
        status?: string;
      };
    };
    const discover = async (name: string) => {
      const id = state.references?.find((r) => r.path === join(root, name))?.workspace
        .destinationId;
      if (!id) throw new Error(`Missing reference for ${name}`);
      const list = async (folder: string) => (await run("destination_list", folder)).entries;
      const entries = await list(id);
      expect(entries.find((e) => e.name === ".env")?.destinationId).toBeUndefined();
      const files = await list(entries.find((e) => e.name === "src")!.destinationId!);
      const file = files.find((e) => e.name === "editor.ts")!.destinationId!;
      const invalid = files.find((e) => e.name === "invalid")!.destinationId!;
      const { version, text: original } = await run("destination_read", file);
      expect(original).toBe(name);
      return {
        file,
        invalid,
        propose: (replacement: string, success = true) =>
          run("destination_propose", file, { expected: version, replacement }, success),
      };
    };
    const active = yield* access.findOpen({ backendId, threadId });
    return {
      root,
      coordinator,
      ctx,
      resolver,
      history,
      threadId,
      discover,
      run,
      view,
      snapshot,
      access,
      state,
      wire,
      notice: prepared.notice,
      active,
    };
  });

export const supported = it.runIf(!!binaryPath && process.platform === "darwin");
