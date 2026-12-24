import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import type { OrchestrationEvent } from "@bigbud/contracts/orchestration/orchestration.events.ts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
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
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { initialize, open } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import { inspectLocalDestination } from "./WorkspaceDestination.local.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { WORKSPACE_COPY_CHUNK_BYTES as part } from "./WorkspaceOwner.copy.ts";
import {
  makeWorkspaceTurnCoordinator,
  type PreparedWorkspaceTurn,
} from "./WorkspaceTurnCoordinator.ts";

const sessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => sessions.get(epoch),
}));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const caller = { threadId: ThreadId.make("thread"), backendId: "backend" };
const unused = (): never => {
  throw new Error("unexpected lookup");
};

it("refuses an explicit move without admitting a copy, read or deletion", () =>
  open(":memory:", async (sql, access) => {
    await Effect.runPromise(initialize(sql));
    const event = {
      threadId: caller.threadId,
      messageId: MessageId.make("move"),
      commandId: "client-move",
    };
    const history = [
      messageEvent({
        ...event,
        sequence: 1,
        text: 'move "/data/original" on source to "/data/output" on destination',
      }),
      turnStartEvent({ ...event, sequence: 2 }),
    ];
    const lookup = vi.fn(unused);
    const resolver = makeWorkspaceDestinationResolver({
      local: {
        backendId: caller.backendId,
        executionTargetId: "local",
        hostIdentity: "controller",
        accountIdentity: "account",
        platform: "darwin",
        bindingRevision: 1,
      },
      lookupRemote: lookup,
      inspectRemote: lookup,
      projects: { getById: lookup },
      catalog: { getStartupProjectCatalog: lookup, getProjectWorktreePaths: lookup },
    });
    const coordinator = makeWorkspaceTurnCoordinator({
      access,
      sql,
      resolver,
      events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
      agent: { getConnection: lookup, getWorkspaceClient: lookup },
    });
    const result = await Effect.runPromise(
      coordinator.prepare({ ...event, sequence: 2, sessionEpoch: 1 }),
    );
    expect(result.turn).toBeNull();
    expect(result).toMatchObject({
      refusal: { status: "moveUnavailable", copied: false, removed: false },
    });
    expect(result.notice).toMatch(
      /Move is unavailable.*atomically delete.*exact file and version.*Nothing was copied or deleted.*explicitly request a copy/,
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(await Effect.runPromise(access.findOpen(caller))).toBeNull();
    expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_transfers`)).toHaveLength(0);
  }));

// A real local stdio owner stands in for the authenticated logical target. Only
// discovery and the provider ACK are fixture-bound. All file I/O uses Rust leases.
it
  .runIf(process.platform === "darwin" && !!binaryPath)
  .each([
    "offline",
    "offline-host",
    "unrelated",
    "renewal-crash",
    "crash-host",
    "crash-content",
    "crash-evidence",
    "crash-publishing",
  ] as const)("keeps only the same interrupted pair across %s", async (mode) => {
  if (!binaryPath) throw new Error("agent required");
  const root = await realpath(await mkdtemp(join(tmpdir(), "copy-renew-")));
  const db = join(root, "state.sqlite");
  const src = join(root, "source"),
    dst = join(root, "new-leaf");
  const payload = Buffer.alloc(part * 2 + 37, "copy-data");
  const history: OrchestrationEvent[] = [];
  const offsets: number[] = [];
  let published = 0,
    interrupted = false,
    online = true;
  const crash = mode.startsWith("crash-") || mode === "renewal-crash";
  const freshHost = mode === "offline-host" || mode === "crash-host";
  const success = mode === "offline" || mode === "renewal-crash";
  const submit = async (revision: number, phase: "begin" | "outage" | "admit" | "finish") => {
    const connection = RemoteAgentConnection.local({
      binaryPath,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: root,
        BIGBUD_AGENT_STATE_DIR: join(root, `agent-${phase}`),
      },
    });
    try {
      const { agentEpoch } = await connection.handshake();
      let freeze: (() => Promise<unknown>) | undefined;
      const send = connection.request.bind(connection);
      vi.spyOn(connection, "request").mockImplementation(async (...args) => {
        const reply = await send(...args);
        if (args[0].type === "scopedCopyStepRequest") {
          const { action, offset } = args[0].value;
          if (action === "read" && offset === part && !interrupted) {
            await freeze?.();
            interrupted = true;
            throw new Error("connection lost after checkpoint");
          }
          if (action === "write") offsets.push(offset);
          if (action === "publish") published++;
        }
        return reply;
      });
      await open(phase === "begin" ? join(root, "live.sqlite") : db, async (sql, access) => {
        if (phase === "begin") {
          await Effect.runPromise(initialize(sql));
          // Freeze the committed SQLite state while the original receipt is still
          // dispatched. The live process's later catch/settlement is not restored.
          freeze = () => Effect.runPromise(sql`VACUUM INTO ${db}`);
        } else {
          const [original] = await Effect.runPromise(
            sql<{ status: string }>`SELECT status FROM workspace_task_receipts WHERE revision=1`,
          );
          expect(original?.status).toBe(phase === "finish" ? "unknown" : "dispatched");
        }
        const owner = {
          backendId: caller.backendId,
          executionTargetId: "ssh:fixture",
          accountIdentity: "account",
          hostIdentity: phase === "finish" && freshHost ? "other" : "host",
          bindingRevision: revision,
          platform: "darwin" as const,
        };
        const local = { ...owner, executionTargetId: "local", hostIdentity: "controller" };
        const resolver = makeWorkspaceDestinationResolver({
          local,
          lookupRemote: () => (online ? Effect.succeed([owner]) : Effect.fail("offline" as const)),
          inspectRemote: (probe) =>
            inspectLocalDestination({ ...probe, owner: local }).pipe(
              Effect.map((value) => ({ ...value, owner: probe.owner })),
            ),
          currentRemote: (id) =>
            online && id === owner.executionTargetId
              ? { owner, connection, agentEpoch, transport: "remote-agent" }
              : undefined,
          projects: { getById: unused },
          catalog: { getStartupProjectCatalog: unused, getProjectWorktreePaths: unused },
        });
        const coordinator = makeWorkspaceTurnCoordinator({
          access,
          sql,
          resolver,
          events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
          agent: { getConnection: unused, getWorkspaceClient: unused },
        });
        const turn = async (text: string) => {
          const sequence = history.length + 2;
          const event = {
            threadId: caller.threadId,
            commandId: `cmd-${sequence}`,
            messageId: MessageId.make(`m-${sequence}`),
          };
          history.push(
            messageEvent({ ...event, sequence: sequence - 1, text }),
            turnStartEvent({ ...event, sequence }),
          );
          return Effect.runPromise(
            coordinator.prepare({ ...event, sequence, sessionEpoch: revision }),
          );
        };
        const invoke = async (prepared: PreparedWorkspaceTurn) => {
          if (!prepared.turn) throw new Error(prepared.notice);
          const { admission, dispatch } = prepared.turn;
          const transferId = /transferId ([a-f0-9]{64})/u.exec(prepared.notice)?.[1];
          if (!transferId) throw new Error("missing transfer");
          beginCodexDestination(ctx, "provider", admission);
          settleCodexDestination(ctx, admission, `native-${revision}`);
          return dispatch(admission, {
            tool: "destination_copy",
            arguments: { transferId },
            requestId: `copy-${revision}`,
          });
        };
        const ctx = createSendTurnHarness().context as unknown as CodexSessionContext;
        Object.assign(ctx.session, {
          threadId: caller.threadId,
          runtimeMode: "approval-required",
          sessionEpoch: revision,
        });
        sessions.set(revision, ctx);
        if (phase === "begin") {
          const result = await invoke(
            await turn(`copy "${src}" on fixture to "${dst}" on fixture`),
          );
          expect(result.success).toBe(false);
          expect(interrupted).toBe(true);
          expect(offsets).toEqual([0]);
          return;
        }
        const before = await Effect.runPromise(access.findOpen(caller));
        if (phase === "outage") {
          online = false;
          for (let index = 0; index < 2; index++) {
            const paused = await turn("Continue");
            expect(paused.turn).toBeNull();
            expect(paused.notice).toMatch(/suspended/);
            const next = await Effect.runPromise(access.findOpen(caller));
            expect(next?.sequence).toBe(history.length);
            expect(next?.task.status).toBe("suspended");
            expect(next?.task.grants).toEqual(before?.task.grants);
          }
          if (mode === "unrelated") await turn("What is the weather?");
          online = true;
          return;
        }
        const prepared = await turn("Continue");
        if (phase === "admit") {
          expect(prepared.turn).not.toBeNull();
          const active = await Effect.runPromise(access.findOpen(caller));
          expect(
            active?.task.grants.every((g) => g.destination.owner.bindingRevision === revision),
          ).toBe(true);
          expect(connection.request).not.toHaveBeenCalled();
          // Drop the admitted turn before a new reader or prefix checkpoint exists.
          if (mode === "crash-publishing")
            await Effect.runPromise(
              sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.phase','publishing','$.prefix.offset',json_extract(checkpoint,'$.request.source.size'),'$.prefix.digest',json_extract(checkpoint,'$.request.source.version'))`,
            );
          if (mode === "crash-evidence")
            await Effect.runPromise(
              sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.ownerRevisions.read',99)`,
            );
          return;
        }
        if (
          freshHost ||
          mode === "unrelated" ||
          mode === "crash-evidence" ||
          mode === "crash-publishing"
        ) {
          if (mode === "crash-publishing") expect(prepared.notice).toMatch(/unconfirmed/);
          expect(prepared.turn).toBeNull();
          expect(connection.request).not.toHaveBeenCalled();
          return;
        }
        const result = await invoke(prepared);
        expect(result.success).toBe(success);
      });
    } finally {
      sessions.clear();
      await connection.closeConfirmed();
    }
  };
  try {
    await writeFile(src, payload);
    await submit(1, "begin");
    await submit(2, crash ? "admit" : "outage");
    if (mode === "crash-content") await writeFile(src, Buffer.alloc(payload.length, 1));
    await submit(3, "finish");
    expect(published).toBe(success ? 1 : 0);
    expect(offsets).toEqual(success ? [0, 0, part, 2 * part] : [0]);
    if (success) expect((await readFile(dst)).equals(payload)).toBe(true);
    else await expect(readFile(dst)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
