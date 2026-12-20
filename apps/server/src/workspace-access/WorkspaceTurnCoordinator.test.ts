import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import tasks from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import transfers from "../persistence/Migrations/202_WorkspaceTransfers.ts";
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

// Only the provider's acknowledgement is simulated here. The real app-server
// test covers native confinement; this suite exercises the Rust and SQLite path.
const sessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => sessions.get(epoch),
}));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const threadId = ThreadId.make("thread_1");
const backendId = "backend";
const requests: OrchestrationEvent[] = [];
const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys=ON`;
  yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
  yield* sql`INSERT INTO projection_threads VALUES (${threadId},NULL)`;
  yield* tasks;
  yield* transfers;
  if (!binaryPath) throw new Error("agent missing");
  const access = makeWorkspaceTaskAccess(sql);
  const view = makeWorkspaceAccessView(sql, access, Effect.succeed({ backendId, threadId }), true);
  const connection = yield* Effect.acquireRelease(
    Effect.sync(() => RemoteAgentConnection.local({ binaryPath })),
    (c) => Effect.promise(() => c.closeConfirmed()),
  );
  const { agentEpoch } = yield* Effect.promise(() => connection.handshake());
  const setup = (revision: number) =>
    makeWorkspaceTurnCoordinator({
      access,
      sql,
      resolver: makeWorkspaceDestinationResolver({
        local: {
          backendId,
          hostIdentity: "host",
          accountIdentity: "account",
          executionTargetId: "local",
          platform: "darwin",
          bindingRevision: revision,
        },
        lookupRemote: () => Effect.succeed([]),
        inspectRemote: () => Effect.die("remote not authorized"),
        catalog: {
          getStartupProjectCatalog: () =>
            Effect.succeed({ projects: [], remainingCount: 0, projectionSequence: 1 }),
          getProjectWorktreePaths: () => Effect.die("unexpected worktree"),
        },
        projects: { getById: () => Effect.succeed(Option.none()) },
      }),
      agent: {
        getConnection: async () => connection,
        agentEpoch,
        getWorkspaceClient: async () => {
          throw new Error("no legacy route");
        },
      },
      events: { readThreadRecentUserTurnEvents: () => Effect.succeed(requests) },
    });
  const ctx = createSendTurnHarness().context as unknown as CodexSessionContext;
  Object.assign(ctx.session, { threadId, runtimeMode: "approval-required", sessionEpoch: 1 });
  sessions.set(1, ctx);
  requests.length = 0;
  const submit = async (text: string, revision = 1) => {
    const sequence = requests.length + 2;
    const event = {
      threadId,
      messageId: MessageId.make(`message-${sequence}`),
      commandId: `client-${sequence}`,
    };
    requests.push(
      messageEvent({ ...event, sequence: sequence - 1, text }),
      turnStartEvent({ ...event, sequence }),
    );
    const prepared = await Effect.runPromise(
      setup(revision).prepare({ threadId, sequence, messageId: event.messageId, sessionEpoch: 1 }),
    );
    if (!prepared.turn) throw new Error(prepared.notice);
    const { admission, dispatch } = prepared.turn;
    beginCodexDestination(ctx, "provider", admission);
    settleCodexDestination(ctx, admission, `native-${sequence}`);
    const state = await Effect.runPromise(view.get({ threadId }));
    return {
      state,
      notice: prepared.notice,
      invoke: (call: Parameters<typeof dispatch>[1]) => dispatch(admission, call),
    };
  };
  return { submit, view };
});

it.runIf(!!binaryPath && process.platform === "darwin")(
  "lists names without contents, renews exact reads and copies to one absent leaf without exposing bytes",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-coordinator-")));
    try {
      const src = join(root, "source"),
        dst = join(root, "copy");
      await writeFile(src, "sensitive fixture contents");
      await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(fixture, ({ submit }) =>
            Effect.promise(async () => {
              const directory = await submit(`list "${root}"`);
              const id = directory.state.references?.[0]?.workspace.destinationId;
              if (!id) throw new Error("missing directory reference");
              expect(
                (
                  await directory.invoke({
                    tool: "destination_read",
                    arguments: { destinationId: id },
                    requestId: "wrong",
                  })
                ).success,
              ).toBe(false);
              const listing = await directory.invoke({
                tool: "destination_list",
                arguments: { destinationId: id },
                requestId: "ls",
              });
              expect(listing.success).toBe(true);
              expect(JSON.stringify(listing)).toContain("source");
              expect(JSON.stringify(listing)).not.toMatch(/sensitive|identity/);
              const read = await submit(`read "${src}"`);
              const fileId = read.state.references?.[0]?.workspace.destinationId;
              if (!fileId) throw new Error("missing file reference");
              const match = await read.invoke({
                tool: "destination_search",
                arguments: { destinationId: fileId, literal: "fixture" },
                requestId: "search",
              });
              expect(JSON.stringify(match)).toContain("byteOffset");
              expect(JSON.stringify(match)).not.toContain("sensitive");
              for (const check of ["lines", "bytes", "json", "shell"]) {
                const result = await read.invoke({
                  tool: "destination_check",
                  arguments: { destinationId: fileId, check },
                  requestId: check,
                });
                expect(result.success).toBe(check !== "shell");
                expect(JSON.stringify(result)).not.toContain("sensitive");
              }
              const resumed = await submit("continue", 2);
              expect(resumed.state.task?.taskId).toBe(read.state.task?.taskId);
              const call = {
                tool: "destination_read",
                arguments: { destinationId: fileId },
                requestId: "read",
              } as const;
              expect((await read.invoke(call)).success).toBe(false);
              expect((await resumed.invoke(call)).success).toBe(true);
              const copy = await submit(`copy "${src}" to "${dst}"`, 2);
              const transferId = /transferId ([a-f0-9]{64})/u.exec(copy.notice)?.[1];
              if (!transferId) throw new Error("no transfer ID");
              await expect(copy.invoke(call)).rejects.toThrow(/authorized copy/);
              const result = await copy.invoke({
                tool: "destination_copy",
                arguments: { transferId },
                requestId: "copy",
              });
              expect(result.success).toBe(true);
              expect(JSON.stringify(result)).not.toContain("sensitive");
              expect(await readFile(dst, "utf8")).toBe(await readFile(src, "utf8"));
            }),
          ),
        ).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
      );
    } finally {
      sessions.clear();
      await rm(root, { recursive: true, force: true });
    }
  },
);
