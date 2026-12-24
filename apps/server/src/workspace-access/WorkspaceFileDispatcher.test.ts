import { mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import { MessageId } from "@bigbud/contracts/core/baseSchemas.ts";

// Model the qualified host in this fixture; the separate app-server probes verify the sandbox.
const isolated = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => isolated.get(epoch),
}));
import {
  beginCodexDestination,
  settleCodexDestination,
} from "../codex/codexAppServerManager.destination.ts";
import { createSendTurnHarness } from "../codex/codexAppServerManager.test.helpers.ts";
import type { CodexSessionContext } from "../codex/codexAppServerManager.types.ts";
import {
  messageEvent,
  turnStartEvent,
} from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import migrate from "../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceFileDispatcher } from "./WorkspaceFileDispatcher.ts";
import { admitWorkspaceFiles } from "./WorkspaceRequest.ts";
import { makeWorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { makeWorkspaceAgentReader } from "./WorkspaceAgentReader.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const threadId = ThreadId.make("thread_1");
const resolver = makeWorkspaceDestinationResolver({
  local: {
    backendId: "backend",
    executionTargetId: "local",
    hostIdentity: "host",
    accountIdentity: "account",
    platform:
      process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux",
    bindingRevision: 1,
  },
  lookupRemote: () => Effect.succeed([]),
  inspectRemote: () => Effect.fail("unavailable" as const),
  projects: { getById: () => Effect.succeed(Option.none()) },
  catalog: {
    getStartupProjectCatalog: () =>
      Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
    getProjectWorktreePaths: () => Effect.die("unexpected worktree request"),
  },
});

const scenario = (
  verb: string,
  check: (subject: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
      yield* sql`INSERT INTO projection_threads VALUES (${threadId},NULL)`;
      yield* migrate;
      const access = makeWorkspaceTaskAccess(sql);
      yield* Effect.promise(async () => check(await fixture(verb, access)));
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
  );

async function fixture(verb: string, access: ReturnType<typeof makeWorkspaceTaskAccess>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-dispatch-")));
  roots.push(root);
  const file = join(root, "target.txt");
  await writeFile(file, "initial");
  const event = { threadId, messageId: "msg", commandId: "client-id" };
  const start = turnStartEvent({ ...event, sequence: 2 });
  if (start.type !== "thread.turn-start-requested") throw new Error("start");
  const admitted = await Effect.runPromise(
    admitWorkspaceFiles(access, resolver, {
      backendId: "backend",
      turnId: "A",
      sessionEpoch: "1",
      start,
      history: [messageEvent({ ...event, sequence: 1, text: `${verb} "${file}"` })],
    }),
  );
  if (admitted.kind !== "admitted") throw new Error(admitted.kind);
  const destinationId = admitted.selected[0]!.destination.id;
  let mutations = 0;
  let reads = 0;
  const { admission, dispatch, revoke } = makeWorkspaceFileDispatcher(admitted, {
    access,
    resolver,
    withLease: async ({ destination }, binding, _signal, use) =>
      use({
        binding: {
          backend: "local",
          hostId: "host",
          accountId: "account",
          generation: 1,
          rootIdentity: destination.rootIdentity,
          canonicalRoot: root,
          relativePath: "target.txt",
          revision: 1,
          taskRevision: binding.revision,
          leaseId: "pinned",
        },
        protocol: 1,
        capabilities: new Set(["read", "replace"]),
        readBounded: async () => {
          reads++;
          return { kind: "read", bytes: Buffer.from("initial"), version: "1" };
        },
        publish: async (operation) => {
          if (operation.kind !== "replace" || operation.expectedVersion !== "1" || mutations)
            return { kind: "denied", reason: "conflict" };
          mutations++;
          return { kind: "written", version: "2" };
        },
      }),
  });
  const { context: base } = createSendTurnHarness();
  const context = base as unknown as CodexSessionContext;
  Object.assign(context.session, { threadId, sessionEpoch: 1, runtimeMode: "approval-required" });
  isolated.set(1, context);
  beginCodexDestination(context, "provider", admission);
  return {
    file,
    access,
    context,
    admitted,
    counts: () => ({ reads, mutations }),
    ack: () => settleCodexDestination(context, admission, "native"),
    revoke,
    read: (id: string = destinationId) =>
      dispatch(admission, {
        tool: "destination_read",
        arguments: { destinationId: id },
        requestId: "read",
      }),
    edit: (replacement = "updated") =>
      dispatch(admission, {
        tool: "destination_edit",
        arguments: { destinationId, expected: "1", replacement },
        requestId: "write",
      }),
  };
}

it("binds trusted text through turn acknowledgement, scoped access and revocation", () =>
  scenario("read", async (f) => {
    expect((await f.read()).success).toBe(false);
    f.ack();
    expect((await f.read("another")).success).toBe(false);
    expect((await f.edit()).success).toBe(false);
    expect((await f.read()).success).toBe(true);
    await f.revoke();
    expect((await f.read()).success).toBe(false);
    expect(f.counts()).toEqual({ reads: 1, mutations: 0 });
  }));
it("replays a confirmed edit once but rejects different payloads", () =>
  scenario("edit", async (f) => {
    f.ack();
    expect((await f.edit()).success).toBe(true);
    expect((await f.edit()).success).toBe(true);
    expect((await f.edit("different")).success).toBe(false);
    expect(f.counts().mutations).toBe(1);
  }));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
it.runIf(process.platform === "darwin" && !!binaryPath)(
  "reads a real file through the scoped agent on an authenticated follow-up",
  () =>
    scenario("read", async (f) => {
      if (!binaryPath) throw new Error("agent binary required");
      f.ack();
      const event = { threadId, messageId: "followup", commandId: "client-2" };
      const start = turnStartEvent({ ...event, sequence: 4 });
      if (start.type !== "thread.turn-start-requested") throw new Error("start");
      const next = await Effect.runPromise(
        admitWorkspaceFiles(
          f.access,
          resolver,
          {
            backendId: "backend",
            turnId: "B",
            sessionEpoch: "1",
            start,
            history: [messageEvent({ ...event, sequence: 3, text: "try again" })],
          },
          f.admitted,
        ),
      );
      if (next.kind !== "admitted") throw new Error(next.kind);
      expect(next.task.taskId).toBe(f.admitted.task.taskId);
      expect((await f.read()).success).toBe(false);
      const connection = RemoteAgentConnection.local({ binaryPath });
      try {
        const { agentEpoch } = await connection.handshake();
        const { destination } = next.selected[0]!;
        const withLease = makeWorkspaceAgentReader(f.access, () => ({
          connection,
          agentEpoch,
          transport: "local",
          owner: destination.owner,
        }));
        const current = makeWorkspaceFileDispatcher(next, {
          access: f.access,
          resolver,
          withLease,
        });
        beginCodexDestination(f.context, "provider", current.admission);
        settleCodexDestination(f.context, current.admission, "native-B");
        const read = () =>
          current.dispatch(current.admission, {
            tool: "destination_read",
            arguments: { destinationId: destination.id },
            requestId: "real",
          });
        const result = await read();
        expect(result.success).toBe(true);
        expect(result.contentItems[0]).toMatchObject({ text: expect.stringContaining("initial") });
        await current.revoke();
        expect((await read()).success).toBe(false);
      } finally {
        await connection.closeConfirmed();
      }
    }),
);

it.runIf(process.platform === "darwin" && !!binaryPath)(
  "coordinates a new-file-only request and replays its receipt without overwriting",
  () =>
    scenario("read", async (f) => {
      if (!binaryPath) throw new Error("agent binary required");
      const connection = RemoteAgentConnection.local({ binaryPath });
      try {
        const { agentEpoch } = await connection.handshake();
        const requested = `${f.file}.proposal`;
        const event = { threadId, messageId: MessageId.make("new-leaf"), commandId: "client-2" };
        const history = [
          messageEvent({ ...event, sequence: 3, text: `create a new file at "${requested}"` }),
          turnStartEvent({ ...event, sequence: 4 }),
        ];
        const coordinator = makeWorkspaceTurnCoordinator({
          access: f.access,
          resolver,
          events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
          agent: {
            agentEpoch,
            getConnection: async () => connection,
            getWorkspaceClient: async () => {
              throw new Error("no fallback");
            },
          },
        });
        const request = { threadId, messageId: event.messageId, sequence: 4, sessionEpoch: 1 };
        expect(
          (await Effect.runPromise(coordinator.prepare({ ...request, sequence: 2 }))).turn,
        ).toBeNull();
        const ready = await Effect.runPromise(coordinator.prepare(request));
        if (!ready.turn) throw new Error(ready.notice);
        const { admission, dispatch } = ready.turn;
        const active = await Effect.runPromise(
          f.access.findOpen({ backendId: "backend", threadId }),
        );
        const destinationId = active!.task.grants[0]!.destination.id;
        expect(ready.notice).toContain(destinationId);
        beginCodexDestination(f.context, "provider", admission);
        settleCodexDestination(f.context, admission, "native-C");
        const create = (content: string) =>
          dispatch(admission, {
            requestId: "create",
            tool: "destination_create",
            arguments: { destinationId, content },
          });
        expect((await create("proposal")).success).toBe(true);
        expect((await create("proposal")).success).toBe(true);
        expect((await create("overwrite")).success).toBe(false);
        expect(await readFile(f.file, "utf8")).toBe("initial");
        expect(await readFile(requested, "utf8")).toBe("proposal");
      } finally {
        await connection.closeConfirmed();
      }
    }),
);

it.runIf(process.platform === "darwin" && !!binaryPath)(
  "cannot submit an unread or stale proposal and never changes the original",
  () =>
    scenario("read", async (f) => {
      if (!binaryPath) throw new Error("agent binary required");
      const connection = RemoteAgentConnection.local({ binaryPath });
      try {
        const { agentEpoch } = await connection.handshake();
        const event = { threadId, messageId: MessageId.make("review"), commandId: "client-2" };
        const history = [
          messageEvent({ ...event, sequence: 3, text: `edit "${f.file}"` }),
          turnStartEvent({ ...event, sequence: 4 }),
        ];
        const coordinator = makeWorkspaceTurnCoordinator({
          access: f.access,
          resolver,
          events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
          agent: {
            agentEpoch,
            getConnection: async () => connection,
            getWorkspaceClient: async () => {
              throw new Error("no fallback");
            },
          },
        });
        const ready = await Effect.runPromise(
          coordinator.prepare({
            threadId,
            messageId: event.messageId,
            sequence: 4,
            sessionEpoch: 1,
          }),
        );
        if (!ready.turn) throw new Error(ready.notice);
        const { admission, dispatch } = ready.turn;
        const active = await Effect.runPromise(
          f.access.findOpen({ backendId: "backend", threadId }),
        );
        const destinationId = active!.task.grants[0]!.destination.id;
        expect(active!.task.grants.map((g) => g.operation).toSorted()).toEqual([
          "inspect",
          "propose",
        ]);
        beginCodexDestination(f.context, "provider", admission);
        settleCodexDestination(f.context, admission, "native-propose");
        const propose = (expected: string) =>
          dispatch(admission, {
            requestId: expected === "not-read" ? "before-read" : "proposal",
            tool: "destination_propose",
            arguments: { destinationId, expected, replacement: "uncommitted" },
          });
        expect((await propose("not-read")).success).toBe(false);
        const read = await dispatch(admission, {
          requestId: "read",
          tool: "destination_read",
          arguments: { destinationId },
        });
        const item = read.contentItems[0];
        if (item?.type !== "inputText" || !read.success) throw new Error("expected file contents");
        await writeFile(f.file, "concurrent edit");
        const result = await propose(JSON.parse(item.text).version);
        expect(result.success).toBe(false);
        expect(result.contentItems[0]).toMatchObject({ text: expect.stringContaining("conflict") });
        expect(await readFile(f.file, "utf8")).toBe("concurrent edit");
      } finally {
        await connection.closeConfirmed();
      }
    }),
);

it("revalidates the leaf before dispatch", () =>
  scenario("edit", async (f) => {
    f.ack();
    await rename(f.file, f.file + ".old");
    await writeFile(f.file, "another");
    expect((await f.edit()).success).toBe(false);
    expect(f.counts().mutations).toBe(0);
  }));
