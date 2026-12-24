import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
  mkdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it, vi } from "vitest";
import { MessageId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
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
import { initialize, open } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import { acknowledgedCopy } from "../transfer/WorkspaceTransfer.copyReplay.ts";
import pending from "../persistence/Migrations/205_WorkspacePublicationRecovery.ts";
import { LocalWorkspaceWatchAgent } from "../remote-agent/localWorkspaceWatchAgent.ts";
import { localPublicationDirectory } from "../workspace-runtime/Layers/LocalWorkspaceAgent.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { makeWorkspaceTurnCoordinator } from "./WorkspaceTurnCoordinator.ts";
import { publicationRecovery, publicationRetirement } from "./WorkspacePublication.recovery.ts";
import { workspaceRecoveryPasses } from "./WorkspaceRecovery.ts";
import { supportsWorkspacePublication, supportsRetirement } from "./WorkspaceOwner.receipt.ts";

const sessions = vi.hoisted(() => new Map<number, CodexSessionContext>());
vi.mock("../codex/codexAppServerManager.isolation.ts", async (original) => ({
  ...(await original<typeof import("../codex/codexAppServerManager.isolation.ts")>()),
  qualifiedCodexSession: (_threadId: string, epoch: number) => sessions.get(epoch),
}));
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const caller = { threadId: ThreadId.make("thread"), backendId: "backend" };
const unavailable = (): never => {
  throw new Error("unexpected lookup");
};
const resolver = (bindingRevision: number, hostIdentity = "fixture") =>
  makeWorkspaceDestinationResolver({
    local: {
      backendId: caller.backendId,
      executionTargetId: "local",
      hostIdentity,
      accountIdentity: `uid:${process.geteuid?.()}`,
      platform: "darwin",
      bindingRevision,
    },
    lookupRemote: unavailable,
    inspectRemote: unavailable,
    projects: { getById: unavailable },
    catalog: { getStartupProjectCatalog: unavailable, getProjectWorktreePaths: unavailable },
  });

it("does not repair or follow an unsafe receipt storage directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "receipt-unsafe-"));
  try {
    const target = join(root, "outside");
    await mkdir(target, { mode: 0o700 });
    await symlink(target, join(root, "scoped-publications"));
    await expect(localPublicationDirectory(root)).rejects.toThrow("Unsafe");
    await expect(localPublicationDirectory(root, "win32")).rejects.toThrow("Unsafe");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Windows has no mode bits; the agent checks owner and DACL before it trusts the folder.
it("accepts a plain directory on Windows without a mode check", async () => {
  const root = await mkdtemp(join(tmpdir(), "receipt-win32-"));
  try {
    await mkdir(join(root, "scoped-publications"), { mode: 0o755 });
    const dir = await localPublicationDirectory(root, "win32");
    expect(dir).toBe(join(await realpath(root), "scoped-publications"));
    await expect(localPublicationDirectory(root)).rejects.toThrow("Unsafe");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Only the provider event/ACK and dropped replies are simulated. The actual
// native publication, journal, fresh agent, and SQLite reopen are used here.
it
  .runIf(!!binaryPath && process.platform === "darwin")
  .each([
    "direct",
    "stream",
    "snapshot",
    "replaced",
    "conflict",
    "wrong-owner",
    "tampered",
    "identical",
    "revoked",
    "live-replay",
    "normal-create",
    "normal-copy",
    "capacity-copy",
    "capacity-create",
  ] as const)("recovers scoped publication without another mutation: %s", async (mode) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "publication-restart-")));
  const dir = await localPublicationDirectory(root);
  const src = join(root, "original"),
    dst = join(root, "output"),
    db = join(root, "db.sqlite");
  const normal = mode.startsWith("normal-");
  const capacity = mode.startsWith("capacity-");
  const direct = [
    "capacity-create",
    "normal-create",
    "direct",
    "live-replay",
    "conflict",
    "identical",
  ].includes(mode);
  const text = mode === "stream" ? "private bytes".repeat(47000) : "private bytes";
  const version = createHash("sha256").update(text).digest("hex");
  const launch = () =>
    new LocalWorkspaceWatchAgent({ publicationDirectory: dir, resolveBinary: () => binaryPath! });
  const event = {
    threadId: caller.threadId,
    messageId: MessageId.make("msg"),
    commandId: "client",
  };
  const start = turnStartEvent({ ...event, sequence: 2 });
  const history = [
    messageEvent({
      ...event,
      text: direct ? `create "${dst}"` : `copy "${src}" to "${dst}"`,
      sequence: 1,
    }),
    start,
  ];
  let agent = launch();
  let published = 0,
    queries = 0;
  try {
    await writeFile(src, text);
    const connection = await agent.getConnection();
    expect(supportsWorkspacePublication(connection)).toBe(true);
    expect(supportsRetirement(connection)).toBe(true);
    if (mode === "snapshot") {
      const supports = connection.supportsCapability.bind(connection);
      vi.spyOn(connection, "supportsCapability").mockImplementation((name, minor = 0) =>
        name === "workspace.scoped-read" && minor > 0 ? false : supports(name, minor),
      );
    }
    const request = connection.request.bind(connection);
    vi.spyOn(connection, "request").mockImplementation(async (...args) => {
      const [frame] = args;
      if (frame.type === "scopedPublicationRequest" && frame.value.action === "publish") {
        expect(frame.value.publicationId).toMatch(/^v2:[a-f0-9]{64}:[a-f0-9]{64}$/u);
        published++;
        if (normal) return request(...args);
        if (capacity) {
          // Simulate the negotiated no-effect capacity reply. The actual full
          // journal + successful slot reuse are exercised in Rust.
          const { requestId, publicationId, version, size } = frame.value;
          return {
            type: "scopedPublicationResponse",
            value: { requestId, publicationId, version, size, status: "capacity" },
          };
        }
        if (mode === "identical") {
          await writeFile(dst, text);
          throw new Error("lost before send");
        }
        if (mode === "conflict") await writeFile(dst, "concurrent writer", { flag: "wx" });
        await request(...args);
        throw new Error("lost after owner commit");
      }
      return request(...args);
    });
    await open(db, async (sql, access) => {
      await Effect.runPromise(initialize(sql));
      await Effect.runPromise(pending.pipe(Effect.provideService(SqlClient.SqlClient, sql)));
      const services = {
        sql,
        access,
        agent,
        resolver: resolver(1),
        events: { readThreadRecentUserTurnEvents: () => Effect.succeed(history) },
      };
      const coordinator = makeWorkspaceTurnCoordinator(services);
      const ctx = createSendTurnHarness().context as unknown as CodexSessionContext;
      Object.assign(ctx.session, {
        threadId: caller.threadId,
        runtimeMode: "approval-required",
        sessionEpoch: 1,
      });
      sessions.set(1, ctx);
      const prepared = await Effect.runPromise(
        coordinator.prepare({ ...event, sessionEpoch: 1, sequence: 2 }),
      );
      if (!prepared.turn) throw new Error(prepared.notice);
      const { admission, dispatch } = prepared.turn;
      beginCodexDestination(ctx, "provider", admission);
      settleCodexDestination(ctx, admission, "native");
      const active = await Effect.runPromise(access.findOpen(caller));
      const invoke = () =>
        direct
          ? dispatch(admission, {
              tool: "destination_create",
              requestId: "create",
              arguments: { destinationId: active!.task.grants[0]!.destination.id, content: text },
            })
          : dispatch(admission, {
              tool: "destination_copy",
              requestId: "copy",
              arguments: { transferId: /transferId ([a-f0-9]{64})/u.exec(prepared.notice)![1]! },
            });
      const response = await invoke();
      expect(response.success).toBe(normal);
      if (capacity) {
        expect(JSON.stringify(response)).toContain("receipt-capacity");
        expect(await Effect.runPromise(sql`SELECT status FROM workspace_task_receipts`)).toEqual([
          { status: "failed" },
        ]);
        expect(await Effect.runPromise(publicationRetirement(sql, services))).toBe(0);
        await expect(readFile(dst)).rejects.toMatchObject({ code: "ENOENT" });
        admission.revoke();
        return;
      }
      expect(published).toBe(1);
      expect(await Effect.runPromise(sql`SELECT status FROM workspace_task_receipts`)).toEqual([
        { status: normal ? "succeeded" : "unknown" },
      ]);
      if (mode === "live-replay") {
        expect(await Effect.runPromise(publicationRecovery(sql, services))).toBe(1);
        expect((await invoke()).success).toBe(true);
        expect(published).toBe(1);
      } else if (mode === "revoked") await Effect.runPromise(access.revoke(active!.task));
      else if (mode === "tampered")
        await Effect.runPromise(sql`UPDATE workspace_task_receipts SET digest='copy:create:wrong'`);
      else if (mode === "direct" || mode === "stream")
        await Effect.runPromise(sql`UPDATE workspace_task_receipts SET status='dispatched'`);
      admission.revoke();
    });
    agent.close();
    await connection.closeConfirmed();
    if (capacity) return;
    if (mode === "replaced") {
      await writeFile(join(root, "replacement"), "external");
      await rename(join(root, "replacement"), dst);
      await writeFile(src, "source changed");
    }
    agent = launch();
    const restarted = await agent.getConnection();
    const query = restarted.request.bind(restarted);
    let retires = 0;
    vi.spyOn(restarted, "request").mockImplementation(async (...args) => {
      const [frame] = args;
      if (frame.type === "scopedPublicationRequest" && frame.value.action === "retire") {
        retires++;
        return query(...args);
      }
      if (frame.type !== "scopedPublicationRequest" || frame.value.action !== "status")
        throw new Error("recovery must never inspect or publish a file");
      queries++;
      return query(...args);
    });
    await open(db, async (sql, access) => {
      const service = publicationRecovery(sql, {
        access,
        agent,
        resolver: resolver(2, mode === "wrong-owner" ? "foreign" : "fixture"),
      });
      const done = Promise.withResolvers<void>();
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* workspaceRecoveryPasses(
              sql,
              { run: Effect.void },
              service.pipe(Effect.ensuring(Effect.sync(() => done.resolve()))),
            ).start;
            yield* Effect.promise(() => done.promise);
          }),
        ),
      );
      const unconfirmed = ["wrong-owner", "identical", "tampered"].includes(mode);
      const [row] = await Effect.runPromise(
        sql`SELECT status,result_id FROM workspace_task_receipts`,
      );
      expect(row).toEqual({
        status: unconfirmed ? "unknown" : mode === "conflict" ? "failed" : "succeeded",
        result_id:
          unconfirmed || mode === "conflict"
            ? null
            : direct || normal
              ? version
              : acknowledgedCopy(version),
      });
      expect(queries).toBe(
        normal || ["wrong-owner", "tampered", "live-replay"].includes(mode) ? 0 : 1,
      );
      expect(await Effect.runPromise(service)).toBe(0);
      const retire = publicationRetirement(sql, { access, agent, resolver: resolver(2) });
      const expected = unconfirmed || mode === "conflict" ? 0 : 1;
      expect(await Effect.runPromise(retire)).toBe(expected);
      expect(await Effect.runPromise(retire)).toBe(0);
      expect(retires).toBe(expected);
      expect(
        await Effect.runPromise(sql`SELECT 1 FROM workspace_publication_tickets`),
      ).toHaveLength(1 - expected);
      expect(
        await Effect.runPromise(sql`SELECT status,result_id FROM workspace_task_receipts`),
      ).toEqual([row]);
      if (mode === "revoked") expect(await Effect.runPromise(access.findOpen(caller))).toBeNull();
      expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_task_turns`)).toHaveLength(1);
    });
    expect(await readFile(dst, "utf8")).toBe(
      mode === "conflict" ? "concurrent writer" : mode === "replaced" ? "external" : text,
    );
    expect(published).toBe(1);
  } finally {
    sessions.clear();
    agent.close();
    await rm(root, { recursive: true, force: true });
  }
});
