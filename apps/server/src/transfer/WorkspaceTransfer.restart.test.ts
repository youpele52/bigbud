import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vitest";
import type { Binding } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import { open, setup } from "./WorkspaceTransfer.databaseFixture.ts";
import {
  runBoundWorkspaceTransfer,
  workspaceTransferGrants,
  type WorkspaceTransferPlan,
} from "./WorkspaceTransfer.access.ts";
import { fixture } from "./WorkspaceTransfer.fixture.ts";
import { WorkspaceTransferDisconnected } from "./WorkspaceTransfer.ts";
import { TRANSFER_LITERAL_MAX_BYTES as limit } from "./transferLiteralSender.ts";

function file(owner: string, root: string, leaf: string | null) {
  return Schema.decodeUnknownSync(WorkspaceDestination)({
    owner: {
      backendId: "backend",
      executionTargetId: owner,
      hostIdentity: `host-${owner}`,
      accountIdentity: "account",
      platform: "linux",
      bindingRevision: 1,
    },
    id: leaf ?? "output",
    revision: 1,
    canonicalRoot: `/${root}`,
    rootIdentity: root,
    scope: "file",
    suffix: ["file"],
    leafIdentity: leaf,
  });
}
const plan: WorkspaceTransferPlan = {
  transferId: "transfer",
  source: file("one", "a", "input"),
  destination: file("two", "b", null),
  sourceVersion: "v1",
  destinationVersion: null,
  size: limit + 1,
  operation: "copy",
  overwrite: "create",
};
const grants = Object.values(workspaceTransferGrants(plan));

it.each([true, false])(
  "requires an explicit task removal grant for moves (granted: %s)",
  (allowed) =>
    open(":memory:", async (sql, access) => {
      const move = { ...plan, operation: "move" as const };
      const permissions = workspaceTransferGrants(move);
      const binding = await setup(
        sql,
        access,
        allowed ? Object.values(permissions) : [permissions.read, permissions.write],
      );
      const f = fixture(plan.size);
      const remove = vi.spyOn(f.deps.source, "remove");
      const result = runBoundWorkspaceTransfer(
        move,
        binding,
        { ...f.deps, sql, access },
        f.cancel.signal,
      );
      if (allowed) {
        expect(await result).toMatchObject({ status: "moved" });
        expect(remove).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toThrow();
        expect(f.state.signals).toHaveLength(0);
        expect(remove).not.toHaveBeenCalled();
      }
    }),
);

it("excludes duplicate live attempts even with a separate journal adapter", () =>
  open(":memory:", async (sql, access) => {
    const binding = await setup(sql, access, grants);
    const f = fixture(plan.size);
    const run = () =>
      runBoundWorkspaceTransfer(plan, binding, { ...f.deps, sql, access }, f.cancel.signal);
    const read = f.reader.read;
    vi.spyOn(f.reader, "read").mockImplementationOnce(async (offset, max) => {
      await expect(run()).rejects.toThrow(/already active/);
      return read(offset, max);
    });
    expect(await run()).toMatchObject({ status: "copied" });
    expect(f.state.offsets).toEqual([0, limit]);
  }));
it.each(["partial", "published"] as const)(
  "recovers %s across a real SQLite close/reopen with a fresh binding",
  async (mode) => {
    const directory = mkdtempSync(join(tmpdir(), "workspace-transfer-"));
    const filename = join(directory, "state.sqlite");
    const f = fixture(plan.size);
    const read = f.reader.read;
    const publish = f.writer.publish;
    const publication = vi.spyOn(f.writer, "publish");
    if (mode === "partial")
      vi.spyOn(f.reader, "read")
        .mockImplementationOnce(read)
        .mockRejectedValueOnce(new WorkspaceTransferDisconnected());
    else
      publication.mockImplementationOnce(async (prefix) => {
        await publish(prefix);
        throw new WorkspaceTransferDisconnected();
      });
    try {
      const stale = await open(filename, async (sql, access) => {
        const binding = await setup(sql, access, grants);
        const result = runBoundWorkspaceTransfer(
          plan,
          binding,
          { ...f.deps, sql, access },
          f.cancel.signal,
        );
        if (mode === "partial") await expect(result).rejects.toThrow(WorkspaceTransferDisconnected);
        else expect(await result).toEqual({ status: "publicationUncertain" });
        const [row] = await Effect.runPromise(
          sql<{ checkpoint: string }>`SELECT checkpoint FROM workspace_transfers`,
        );
        expect(row?.checkpoint).not.toContain(binding.handle);
        expect(row?.checkpoint).not.toMatch(/read-only|write-only|example/);
        expect(JSON.parse(row!.checkpoint).prefix.offset).toBe(
          mode === "partial" ? limit : plan.size,
        );
        return binding;
      });
      await open(filename, async (sql, access) => {
        const run = (binding: Binding) =>
          runBoundWorkspaceTransfer(plan, binding, { ...f.deps, sql, access }, f.cancel.signal);
        await expect(run(stale)).rejects.toThrow();
        const turn = { sessionEpoch: "fresh", turnId: "next" };
        const task = await Effect.runPromise(access.resume({ ...stale, ...turn, grants }));
        const fresh = {
          ...stale,
          ...turn,
          handle: task.handle!,
          revision: task.revision,
          nativeTurnId: "second",
        };
        await expect(run(fresh)).rejects.toThrow();
        await Effect.runPromise(access.bind(fresh));
        const result = await run(fresh);
        expect(result.status).toBe("copied");
        expect(await run(fresh)).toEqual(result);
        expect(f.state.offsets).toEqual([0, limit]);
        expect(publication).toHaveBeenCalledOnce();
        expect(f.staged.equals(f.source)).toBe(true);
        const [row] = await Effect.runPromise(
          sql<{ checkpoint: string }>`SELECT checkpoint FROM workspace_transfers`,
        );
        expect(JSON.parse(row!.checkpoint)).toMatchObject({
          phase: "finished",
          request: { revision: fresh.revision },
          result,
        });
        expect(
          await Effect.runPromise(
            sql`SELECT 1 FROM workspace_task_receipts WHERE status IN ('unknown','dispatched')`,
          ),
        ).toHaveLength(0);
        await Effect.runPromise(sql`DELETE FROM projection_threads`);
        expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_transfers`)).toHaveLength(0);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("does not compose disjoint task grants or accept changed transfer intent", () =>
  open(":memory:", async (sql, access) => {
    const f = fixture(plan.size);
    const first = workspaceTransferGrants(plan);
    const other = { ...plan, transferId: "different" };
    const binding = await setup(sql, access, [first.read, workspaceTransferGrants(other).write]);
    const authorize = vi.spyOn(f.deps.authority, "authorize");
    for (const candidate of [plan, other, { ...plan, sourceVersion: "changed" }]) {
      await expect(
        runBoundWorkspaceTransfer(candidate, binding, { ...f.deps, sql, access }, f.cancel.signal),
      ).rejects.toThrow();
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(await Effect.runPromise(sql`SELECT 1 FROM workspace_transfers`)).toHaveLength(0);
  }));

it("aborts an in-flight owner operation when WorkspaceTaskAccess revokes the task", () =>
  open(":memory:", async (sql, access) => {
    const f = fixture(plan.size);
    const binding = await setup(sql, access, grants);
    vi.spyOn(f.reader, "read").mockImplementation(async () => {
      await Effect.runPromise(access.revoke(binding));
      expect(f.state.signals.every((s) => s.aborted)).toBe(true);
      return Buffer.from("x");
    });
    await expect(
      runBoundWorkspaceTransfer(plan, binding, { ...f.deps, sql, access }, f.cancel.signal),
    ).rejects.toThrow();
    expect(f.state.written).toBe(0);
    expect(f.deps.destination.discardOwned).toHaveBeenCalledOnce();
  }));
