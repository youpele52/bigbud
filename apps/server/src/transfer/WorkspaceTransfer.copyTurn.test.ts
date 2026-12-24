import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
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
import { prepareWorkspaceCopy } from "../workspace-access/WorkspaceCopyTurn.ts";
import { makeWorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import { initialize, open } from "./WorkspaceTransfer.databaseFixture.ts";
import {
  WORKSPACE_COPY_CHUNK_BYTES as part,
  supportsWorkspaceCopy,
} from "../workspace-access/WorkspaceOwner.copy.ts";
import { recoverWorkspaceCopies } from "./WorkspaceTransfer.copyReplay.ts";

// Only the qualified provider acknowledgement is simulated. Both file operations,
// admission, task dispatch, journal checkpoints and the reopened DB are real.
const sessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => sessions.get(epoch),
}));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const threadId = ThreadId.make("thread");
const local = {
  backendId: "backend",
  executionTargetId: "local",
  hostIdentity: "host",
  accountIdentity: "account",
  platform: process.platform === "linux" ? ("linux" as const) : ("darwin" as const),
  bindingRevision: 1,
};
const unused = (): never => {
  throw new Error("unexpected lookup");
};
const resolve = (bindingRevision = 1) =>
  makeWorkspaceDestinationResolver({
    local: { ...local, bindingRevision },
    lookupRemote: unused,
    inspectRemote: unused,
    projects: { getById: unused },
    catalog: { getStartupProjectCatalog: unused, getProjectWorktreePaths: unused },
  });

it
  .runIf(!!binaryPath && ["linux", "darwin"].includes(process.platform))
  .each([
    "staged",
    "lost",
    "confirmed",
    "continue",
    "restart",
    "tampered",
    "edited",
    "exists",
    "unknown",
    "otherHost",
    "retry",
  ] as const)("reconciles the original trusted copy after SQLite restart: %s", async (mode) => {
  if (!binaryPath) throw new Error("agent required");
  const root = await realpath(await mkdtemp(join(tmpdir(), "copy-restart-")));
  const src = join(root, "source"),
    dst = join(root, "destination"),
    db = join(root, "copy.sqlite"),
    snapshot = join(root, "staged.sqlite");
  const resuming = [
    "continue",
    "restart",
    "tampered",
    "edited",
    "exists",
    "unknown",
    "otherHost",
    "retry",
  ].includes(mode);
  const content = resuming ? "x".repeat(part * 3 + 13) : "private copy payload";
  const version = createHash("sha256").update(content).digest("hex");
  let connection = RemoteAgentConnection.local({
    binaryPath,
    env: { HOME: root, PATH: "/usr/bin:/bin", BIGBUD_AGENT_STATE_DIR: join(root, "agent") },
  });
  try {
    await writeFile(src, content);
    const { agentEpoch } = await connection.handshake();
    if (!resuming) {
      const supports = connection.supportsCapability.bind(connection);
      vi.spyOn(connection, "supportsCapability").mockImplementation(
        (name, minor = 0) => minor === 0 && supports(name),
      );
    } else {
      expect(supportsWorkspaceCopy(connection, "read")).toBe(true);
      expect(supportsWorkspaceCopy(connection, "create")).toBe(true);
    }
    const current = (id: string) =>
      id === "local"
        ? { owner: local, connection, agentEpoch, transport: "local" as const }
        : undefined;
    const event = { threadId, commandId: "client-1", messageId: "message" };
    const start = turnStartEvent({ ...event, sequence: 2 });
    if (start.type !== "thread.turn-start-requested") throw new Error("start required");
    const history = [
      messageEvent({ ...event, sequence: 1, text: `copy "${src}" to "${dst}"` }),
      start,
    ];
    const request = {
      backendId: local.backendId,
      turnId: start.eventId,
      sessionEpoch: "1",
      start,
      history,
    };
    const ctx = createSendTurnHarness().context as unknown as CodexSessionContext;
    Object.assign(ctx.session, { threadId, runtimeMode: "approval-required", sessionEpoch: 1 });
    sessions.set(1, ctx);
    let publishes = 0;
    let interrupted = false;
    const writeOffsets: number[] = [];
    const send = connection.request.bind(connection);
    await open(db, async (sql, access) => {
      await Effect.runPromise(initialize(sql));
      const first = await Effect.runPromise(
        prepareWorkspaceCopy({ access, sql, current, resolver: resolve() }, request),
      );
      if (!first?.turn) throw new Error(first?.notice ?? "missing copy admission");
      const { dispatch, admission } = first.turn;
      beginCodexDestination(ctx, "provider", admission);
      settleCodexDestination(ctx, admission, "native");
      const transferId = /transferId ([a-f0-9]{64})/u.exec(first.notice)?.[1];
      if (!transferId) throw new Error("missing transfer");
      vi.spyOn(connection, "request").mockImplementation(async (...args) => {
        const reply = await send(...args);
        if (args[0].type === "scopedCopyStepRequest") {
          const { action, offset } = args[0].value;
          if (action === "write") writeOffsets.push(offset);
          if (action === "publish") publishes++;
          if (!interrupted && action === "read" && offset === part) {
            interrupted = true;
            throw new Error("lost stream");
          }
        }
        if (mode === "staged" && args[0].type === "scopedCreateStageRequest") {
          // Freeze exactly the independently committed state at the stage boundary.
          await Effect.runPromise(sql`VACUUM INTO ${snapshot}`);
          throw new Error("interrupted before publish");
        }
        if (args[0].type === "scopedCreatePublishRequest") {
          publishes++;
          if (mode === "lost") throw new Error("publish acknowledgement lost");
        }
        return reply;
      });
      if (mode === "confirmed") {
        for (const args of [
          { transferId, operation: "move" },
          { transferId, destinationId: "other" },
          { transferId: "foreign" },
        ]) {
          await expect(
            dispatch(admission, { tool: "destination_copy", requestId: "forged", arguments: args }),
          ).rejects.toThrow(/authorized copy/);
        }
        expect(connection.request).not.toHaveBeenCalled();
      }
      const response = await dispatch(admission, {
        tool: "destination_copy",
        requestId: "copy",
        arguments: { transferId },
      });
      expect(response.success).toBe(mode === "confirmed");
      if (mode === "confirmed") {
        await Effect.runPromise(
          sql`UPDATE workspace_task_receipts SET status='dispatched',result_id=NULL`,
        );
      }
    });
    sessions.clear();
    const calls = vi.mocked(connection.request).mock.calls.length;
    await open(mode === "staged" ? snapshot : db, async (sql, access) => {
      // Startup runs before any prepare call, binding, owner lookup or filesystem access.
      expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(
        mode === "confirmed" ? 1 : 0,
      );
      expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(0);
      expect(connection.request).toHaveBeenCalledTimes(calls);
      if (resuming) {
        expect(interrupted).toBe(true);
        const [checkpoint] = await Effect.runPromise(
          sql<{ checkpoint: string }>`SELECT checkpoint FROM workspace_transfers`,
        );
        expect(JSON.parse(checkpoint!.checkpoint)).toMatchObject({
          phase: "streaming",
          prefix: { offset: part },
        });
        if (mode === "tampered")
          await Effect.runPromise(
            sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.prefix.digest',${"0".repeat(64)})`,
          );
        if (mode === "edited") await writeFile(src, "z".repeat(content.length));
        if (mode === "exists") await writeFile(dst, "external");
        if (mode === "unknown")
          await Effect.runPromise(
            sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.phase','publishing')`,
          );
        const previous = await Effect.runPromise(
          access.findOpen({ backendId: local.backendId, threadId }),
        );
        if (!previous) throw new Error("missing task");
        await connection.closeConfirmed();
        connection = RemoteAgentConnection.local({
          binaryPath,
          env: { HOME: root, PATH: "/usr/bin:/bin", BIGBUD_AGENT_STATE_DIR: join(root, "agent2") },
        });
        const fresh = await connection.handshake();
        const freshOwner = {
          ...local,
          bindingRevision: 2,
          hostIdentity: mode === "otherHost" ? "changed" : local.hostIdentity,
        };
        const renewedCurrent = (id: string) =>
          id === "local"
            ? {
                owner: freshOwner,
                connection,
                agentEpoch: fresh.agentEpoch,
                transport: "local" as const,
              }
            : undefined;
        const freshSend = connection.request.bind(connection);
        vi.spyOn(connection, "request").mockImplementation(async (...args) => {
          if (args[0].type === "scopedCopyStepRequest") {
            if (args[0].value.action === "write") writeOffsets.push(args[0].value.offset);
            if (args[0].value.action === "publish") publishes++;
          }
          return freshSend(...args);
        });
        const next = { threadId, commandId: "client-2", messageId: "next" };
        const continued = turnStartEvent({ ...next, sequence: 4 });
        if (continued.type !== "thread.turn-start-requested")
          throw new Error("missing continuation");
        const followUp = {
          ...request,
          sessionEpoch: "2",
          start: continued,
          turnId: continued.eventId,
          history: [
            ...history,
            messageEvent({
              ...next,
              sequence: 3,
              text: mode === "retry" ? "try again" : "Continue",
            }),
            continued,
          ],
        };
        const secondCtx = createSendTurnHarness().context as unknown as CodexSessionContext;
        Object.assign(secondCtx.session, {
          threadId,
          runtimeMode: "approval-required",
          sessionEpoch: 2,
        });
        sessions.set(2, secondCtx);
        const prepared = await Effect.runPromise(
          prepareWorkspaceCopy(
            { access, sql, current: renewedCurrent, resolver: resolve(2) },
            mode === "restart" ? { ...request, sessionEpoch: "2" } : followUp,
            mode === "restart" ? undefined : previous?.task,
          ),
        );
        if (["restart", "exists", "unknown", "otherHost", "retry"].includes(mode)) {
          expect(prepared?.turn).toBeNull();
          expect(connection.request).not.toHaveBeenCalled();
          expect(publishes).toBe(0);
          expect(await Effect.runPromise(access.inspect(previous.task))).toEqual(previous.task);
          return;
        }
        if (!prepared?.turn) throw new Error(prepared?.notice ?? "No resume");
        const renewed = await Effect.runPromise(access.inspect(previous.task));
        expect(renewed.revision).toBe(previous.task.revision + 1);
        expect(renewed.grants).toHaveLength(2);
        for (const grant of renewed.grants) {
          expect(grant.destination.owner.bindingRevision).toBe(2);
          expect(grant.destination.revision).toBe(2);
          expect(previous.task.grants.map((g) => g.operation)).not.toContain(grant.operation);
        }
        const { admission, dispatch } = prepared.turn;
        beginCodexDestination(secondCtx, "provider", admission);

        const transferId = /transferId ([a-f0-9]{64})/u.exec(prepared.notice)?.[1];
        if (!transferId) throw new Error("missing transfer");
        await expect(
          dispatch(admission, {
            tool: "destination_copy",
            requestId: "early",
            arguments: { transferId },
          }),
        ).rejects.toThrow();
        expect(connection.request).not.toHaveBeenCalled();
        settleCodexDestination(secondCtx, admission, "next-native");
        const response = await dispatch(admission, {
          tool: "destination_copy",
          requestId: "resume",
          arguments: { transferId },
        });
        if (mode === "edited") {
          expect(response.success).toBe(false);
          expect(writeOffsets).toEqual([0]);
          expect(publishes).toBe(0);
          await expect(readFile(dst)).rejects.toMatchObject({ code: "ENOENT" });
          return;
        }
        expect(response.success).toBe(mode !== "tampered");
        expect(writeOffsets).toEqual(
          mode === "tampered" ? [0, 0] : [0, 0, part, part * 2, part * 3],
        );
        expect(publishes).toBe(mode === "tampered" ? 0 : 1);
        if (mode === "tampered")
          await expect(readFile(dst)).rejects.toMatchObject({ code: "ENOENT" });
        else expect(await readFile(dst, "utf8")).toBe(content);
        return;
      }
      const resolver = resolve(2);
      const revalidate = vi.spyOn(resolver, "revalidate");
      const admit = vi.spyOn(access, "admit");
      const result = await Effect.runPromise(
        prepareWorkspaceCopy({ access, sql, current, resolver }, { ...request, sessionEpoch: "2" }),
      );
      expect(result?.turn).toBeNull();
      expect(result?.notice).toMatch(
        mode === "confirmed" ? /owner confirmed the original copy/ : /publication is unconfirmed/,
      );
      expect(result?.notice).not.toContain("No copy was made");
      expect(admit).not.toHaveBeenCalled();
      expect(revalidate).toHaveBeenCalledTimes(2);
      const [row] = await Effect.runPromise(
        sql<{
          checkpoint: string;
          status: string;
          result_id: string | null;
        }>`SELECT checkpoint,r.status,r.result_id FROM workspace_transfers JOIN workspace_task_receipts r USING(task_id)`,
      );
      expect(row?.status).toBe(mode === "confirmed" ? "succeeded" : "unknown");
      expect(row?.result_id).toBe(mode === "confirmed" ? version : null);
      expect(row?.checkpoint).not.toMatch(/publicationId|stagingId|private copy payload/);
      expect(JSON.parse(row!.checkpoint).ownerVersion).toBe(
        mode === "confirmed" ? version : undefined,
      );
    });
    if (resuming) return;
    expect(connection.request).toHaveBeenCalledTimes(calls);
    expect(publishes).toBe(mode === "staged" ? 0 : 1);
    if (mode === "staged") await expect(readFile(dst)).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await readFile(dst, "utf8")).toBe(content);
  } finally {
    sessions.clear();
    await connection.closeConfirmed();
    await rm(root, { recursive: true, force: true });
  }
});
