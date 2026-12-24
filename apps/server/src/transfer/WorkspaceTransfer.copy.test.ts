import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WorkspaceDestination,
  type WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { inspectLocalDestination } from "../workspace-access/WorkspaceDestination.local.ts";
import { makeWorkspaceDestinationResolver } from "../workspace-access/WorkspaceDestinationResolver.ts";
import { workspaceCopyProgress } from "../workspace-access/WorkspaceProgress.ts";
import { WORKSPACE_COPY_CHUNK_BYTES as part } from "../workspace-access/WorkspaceOwner.copy.ts";
import { runWorkspaceCopy, workspaceCopyGrants } from "./WorkspaceTransfer.copy.ts";
import { open, setup } from "./WorkspaceTransfer.databaseFixture.ts";

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const local: WorkspaceDestinationOwner = {
  backendId: "backend",
  executionTargetId: "local",
  hostIdentity: "fixture-a",
  accountIdentity: "account",
  platform: process.platform === "linux" ? "linux" : "darwin",
  bindingRevision: 1,
};
const second = { ...local, executionTargetId: "fixture-b", hostIdentity: "fixture-b" };
const unused = (): never => {
  throw new Error("unexpected project lookup");
};

// Both fixture owners are disposable local Rust subprocesses. Only the logical target
// identity differs; no SSH configuration, network address or external host is involved.
function fixtureResolver() {
  return makeWorkspaceDestinationResolver({
    local,
    lookupRemote: () => Effect.succeed([second]),
    inspectRemote: (probe) =>
      inspectLocalDestination({ ...probe, owner: local }).pipe(
        Effect.map((value) => ({ ...value, owner: probe.owner })),
      ),
    projects: { getById: unused },
    catalog: { getStartupProjectCatalog: unused, getProjectWorktreePaths: unused },
  });
}

it("rejects moves, existing leaves, replacement and unqualified owners before reading", async () => {
  const selection = (owner: WorkspaceDestinationOwner, leafIdentity: string | null) => ({
    request: {
      target: { executionTargetId: owner.executionTargetId },
      path: "/fixture/file",
      scope: "file" as const,
    },
    destination: WorkspaceDestination.make({
      owner,
      id: WorkspaceDestination.fields.id.make(owner.executionTargetId),
      revision: 1,
      scope: "file",
      canonicalRoot: "/fixture",
      rootIdentity: "root",
      suffix: ["file"],
      leafIdentity,
    }),
  });
  const input = {
    transferId: "proposal",
    source: selection(local, "leaf"),
    destination: selection(second, null),
  };
  expect(() =>
    workspaceCopyGrants({ ...input, destination: selection(second, "exists") }),
  ).toThrow();
  // Different connection IDs/accounts can still name the same physical file.
  const alias = selection({ ...local, executionTargetId: "alias", accountIdentity: "other" }, null);
  expect(() => workspaceCopyGrants({ ...input, destination: alias })).toThrow();
  expect(() =>
    workspaceCopyGrants({
      ...input,
      destination: {
        ...alias,
        destination: { ...alias.destination, canonicalRoot: "/another-mount" },
      },
    }),
  ).toThrow();
  expect(() =>
    workspaceCopyGrants({
      ...input,
      destination: {
        ...input.destination,
        destination: { ...input.destination.destination, id: input.source.destination.id },
      },
    }),
  ).toThrow();
  for (const invalid of [{ operation: "move" }, { overwrite: "replace" }]) {
    const changed = structuredClone(input);
    Object.assign(changed, invalid);
    expect(() => workspaceCopyGrants(changed)).toThrow();
  }
  await open(":memory:", async (sql, access) => {
    const task = await setup(sql, access, workspaceCopyGrants(input));
    const result = await runWorkspaceCopy(
      input,
      task,
      { access, sql, current: () => undefined, resolver: { revalidate: unused } },
      new AbortController().signal,
    );
    expect(result).toEqual({ status: "denied" });
    expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_transfers`)).toHaveLength(0);
  });
});

it
  .runIf((process.platform === "darwin" || process.platform === "linux") && !!binaryPath)
  .each([
    "copy",
    "move",
    "changed",
    "conflict",
    "lost",
    "oversize",
    "revoked",
    "stream",
    "cancelStream",
    "lateSourceEdit",
    "lateCreator",
    "abortStream",
    "lostStream",
    "abortAfterPublish",
    "ackJournalFailure",
    "streamAckJournalFailure",
  ] as const)("mediates an exact file between two real agents: %s", async (mode) => {
  if (!binaryPath) throw new Error("agent binary required");
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-copy-")));
  const sourcePath = join(root, "a", "input");
  const destinationPath = join(root, "b", "output");
  const finalStageRace = ["lateSourceEdit", "lateCreator", "abortStream"].includes(mode);
  const streaming =
    finalStageRace ||
    [
      "stream",
      "cancelStream",
      "lostStream",
      "abortAfterPublish",
      "streamAckJournalFailure",
    ].includes(mode);
  const abort = new AbortController();
  const bytes = randomBytes(streaming ? 3 * part + 53 : 512 * 1024 + (mode === "oversize" ? 1 : 0));
  const agent = (name: string) =>
    RemoteAgentConnection.local({
      binaryPath,
      env: { HOME: root, BIGBUD_AGENT_STATE_DIR: join(root, name), PATH: "/usr/bin:/bin" },
    });
  const reader = agent("reader-state");
  const writer = agent("writer-state");
  try {
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    await writeFile(sourcePath, bytes);
    const a = await reader.handshake();
    const b = await writer.handshake();
    // Exercise the bounded pre-stream negotiated version with real owner calls.
    const supports = reader.supportsCapability.bind(reader);
    if (!streaming)
      vi.spyOn(reader, "supportsCapability").mockImplementation(
        (name, minor = 0) => minor === 0 && supports(name),
      );
    expect(reader.supportsCapability("workspace.scoped-read")).toBe(true);
    expect(writer.supportsCapability("workspace.scoped-create")).toBe(true);
    const resolver = fixtureResolver();
    const select = async (path: string, executionTargetId: string) => {
      const request = { path, scope: "file" as const, target: { executionTargetId } };
      const result = await Effect.runPromise(resolver.resolve(request));
      if (result.status !== "resolved") throw new Error("fixture did not resolve");
      return { request, destination: result.destination };
    };
    const source = await select(sourcePath, "local");
    const destination = await select(destinationPath, second.executionTargetId);
    const input = { transferId: "test-copy", source, destination };
    const current = (id: string) =>
      id === "local"
        ? {
            owner: local,
            transport: "local" as const,
            connection: reader,
            agentEpoch: a.agentEpoch,
          }
        : id === second.executionTargetId
          ? {
              owner: second,
              transport: "remote-agent" as const,
              connection: writer,
              agentEpoch: b.agentEpoch,
            }
          : undefined;
    await open(":memory:", async (sql, access) => {
      const grants = workspaceCopyGrants(input);
      const task = await setup(sql, access, grants);
      if (mode === "move") {
        const sourceRequest = vi.spyOn(reader, "request");
        const targetRequest = vi.spyOn(writer, "request");
        const result = await runWorkspaceCopy(
          { ...input, operation: "move" },
          task,
          { access, sql, current, resolver },
          abort.signal,
        );
        expect(result).toEqual({
          status: "moveUnavailable",
          reason: "atomic-source-removal-unsupported",
          copied: false,
          removed: false,
        });
        expect(sourceRequest).not.toHaveBeenCalled();
        expect(targetRequest).not.toHaveBeenCalled();
        expect(await readFile(sourcePath)).toEqual(bytes);
        await expect(readFile(destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_transfers`)).toHaveLength(0);
        expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_task_receipts`)).toHaveLength(0);
        return;
      }
      if (mode.endsWith("JournalFailure"))
        await Effect.runPromise(sql`CREATE TRIGGER reject_confirmation BEFORE UPDATE ON workspace_transfers
        WHEN json_extract(NEW.checkpoint,'$.phase')='confirmed' BEGIN SELECT RAISE(FAIL,'confirmation unavailable'); END`);
      await expect(
        Effect.runPromise(
          access.authorize(task, { destination: source.destination, operation: "inspect" }),
        ),
      ).rejects.toThrow();
      await expect(
        Effect.runPromise(
          access.authorize(task, { destination: destination.destination, operation: "create" }),
        ),
      ).rejects.toThrow();
      const request = writer.request.bind(writer);
      let published = 0;
      let closed = 0;
      const offsets: number[] = [];
      const invocationId = `workspace-copy:${input.transferId}`;
      vi.spyOn(writer, "request").mockImplementation(async (...args) => {
        const reply = await request(...args);
        if (args[0].type === "scopedCopyStepRequest") {
          const { action, offset } = args[0].value;
          if (action === "close") closed++;
          if (action === "attest" && offset === bytes.length) {
            if (mode === "lateSourceEdit") await writeFile(sourcePath, Buffer.alloc(bytes.length));
            if (mode === "lateCreator")
              await writeFile(destinationPath, "competitor", { flag: "wx" });
            if (mode === "abortStream") abort.abort();
          }
          if (action === "write" || action === "publish") {
            const progress = workspaceCopyProgress(access, task, invocationId);
            if (progress) offsets.push(progress.bytes);
            if (mode === "cancelStream" && offset === part)
              await Effect.runPromise(access.revoke(task));
            if (action === "publish") {
              published++;
              if (mode === "abortAfterPublish") abort.abort();
              if (mode === "lostStream" || mode === "abortAfterPublish")
                throw new Error("lost stream publication");
            }
          }
        }
        if (args[0].type === "scopedCreateStageRequest") {
          if (mode === "changed") await writeFile(sourcePath, Buffer.alloc(bytes.length));
          if (mode === "conflict") await writeFile(destinationPath, "existing");
          if (mode === "revoked") await Effect.runPromise(access.revoke(task));
        }
        if (args[0].type === "scopedCreatePublishRequest") {
          published++;
          if (mode === "lost") throw new Error("publication response lost");
        }
        return reply;
      });
      const run = (signal = abort.signal) =>
        runWorkspaceCopy(input, task, { access, sql, current, resolver }, signal);
      const result = await run();
      if (mode.endsWith("JournalFailure")) {
        const version = createHash("sha256").update(bytes).digest("hex");
        expect(result).toEqual({ status: "copied", version, size: bytes.length });
        const [row] = await Effect.runPromise(
          sql<{
            checkpoint: string;
            status: string;
            result_id: string;
          }>`SELECT checkpoint,r.status,r.result_id FROM workspace_transfers JOIN workspace_task_receipts r USING(task_id)`,
        );
        expect(JSON.parse(row!.checkpoint).phase).toBe("publishing");
        expect(row).toMatchObject({
          status: "succeeded",
          result_id: `scoped-copy:ack:v1:${version}`,
        });
        expect(await run()).toEqual(result);
        // A digest alone does not establish that our publication created a file.
        await Effect.runPromise(sql`UPDATE workspace_task_receipts SET result_id=${version}`);
        expect(await run()).toEqual({ status: "publicationUncertain" });
        expect(published).toBe(1);
        expect((await readFile(destinationPath)).equals(bytes)).toBe(true);
        return;
      }
      if (streaming) {
        expect(workspaceCopyProgress(access, task, invocationId)).toBeUndefined();
        if (finalStageRace) {
          expect(published).toBe(0);
          expect(closed).toBeGreaterThan(0);
          expect(["denied", "interrupted"]).toContain(result.status);
          if (mode === "lateCreator")
            expect(await readFile(destinationPath, "utf8")).toBe("competitor");
          else await expect(readFile(destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
          return;
        }
        if (mode === "cancelStream") {
          expect(offsets).toEqual([0, part]);
          expect(result.status).toBe("denied");
          expect(closed).toBeGreaterThan(0);
          expect(published).toBe(0);
          await expect(readFile(destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
        } else {
          expect(offsets).toEqual([0, part, part * 2, part * 3, bytes.length]);
          expect(result.status).toBe(mode === "stream" ? "copied" : "publicationUncertain");
          expect(await run(new AbortController().signal)).toEqual(result);
          expect(published).toBe(1);
          expect((await readFile(destinationPath)).equals(bytes)).toBe(true);
        }
        return;
      }
      if (mode === "copy" || mode === "lost") {
        const version = createHash("sha256").update(bytes).digest("hex");
        expect(result).toEqual(
          mode === "copy"
            ? { status: "copied", version, size: bytes.length }
            : { status: "publicationUncertain" },
        );
        expect(await run()).toEqual(result);
        if (mode === "copy") {
          // Simulate a crash after the journal commit but before task settlement.
          await Effect.runPromise(
            sql`UPDATE workspace_task_receipts SET status='dispatched',result_id=NULL`,
          );
          const turn = { sessionEpoch: "fresh", turnId: "next" };
          await expect(
            Effect.runPromise(access.resume({ ...task, ...turn, grants })),
          ).rejects.toThrow();
          expect(await run()).toEqual(result);
          expect(
            await Effect.runPromise(
              sql`SELECT 1 FROM workspace_task_receipts WHERE status='succeeded' AND result_id IS NOT NULL`,
            ),
          ).toHaveLength(1);
        }
        expect(published).toBe(1);
        expect((await readFile(destinationPath)).equals(bytes)).toBe(true);
        const [row] = await Effect.runPromise(
          sql<{ checkpoint: string }>`SELECT checkpoint FROM workspace_transfers`,
        );
        expect(JSON.parse(row!.checkpoint)).toMatchObject({
          phase: mode === "copy" ? "confirmed" : "publishing",
          prefix: { offset: bytes.length, digest: version },
        });
        expect(row!.checkpoint).not.toContain(task.handle);
        expect(row!.checkpoint.length).toBeLessThan(4096);
      } else {
        expect(result.status).toBe("denied");
        expect(published).toBe(0);
        if (mode === "conflict") expect(await readFile(destinationPath, "utf8")).toBe("existing");
        else await expect(readFile(destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
      }
    });
  } finally {
    await Promise.allSettled([reader.closeConfirmed(), writer.closeConfirmed()]);
    await rm(root, { recursive: true, force: true });
  }
});
