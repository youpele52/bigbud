import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import { open, setup } from "./WorkspaceTransfer.databaseFixture.ts";
import { fixture } from "./WorkspaceTransfer.fixture.ts";
import { runBoundWorkspaceTransfer, workspaceTransferGrants } from "./WorkspaceTransfer.access.ts";
import type { AtomicMoveOwner, AtomicMoveStatus } from "./WorkspaceTransfer.atomicMove.ts";

// A transactional namespace fixture ONLY. Unlike a path-based filesystem rename,
// SQLite can enforce both source preconditions and absence in a single mutation.
const version = createHash("sha256").update("initial").digest("hex");
const file = (name: string, leafIdentity: string | null) =>
  WorkspaceDestination.make({
    id: WorkspaceDestination.fields.id.make(name),
    revision: 1,
    scope: "file",
    canonicalRoot: "/files",
    rootIdentity: "directory",
    suffix: [name],
    leafIdentity,
    owner: {
      backendId: "backend",
      executionTargetId: "local",
      hostIdentity: "machine",
      accountIdentity: "account",
      platform: "darwin",
      bindingRevision: 1,
    },
  });
const plan = {
  source: file("from", "original"),
  destination: file("to", null),
  operation: "move" as const,
  overwrite: "create" as const,
  transferId: "fixture-move",
  sourceVersion: version,
  destinationVersion: null,
  size: 7,
};

it.each([
  "lost-ack",
  "changed-content",
  "swapped-source",
  "destination-race",
  "unqualified",
  "no-removal",
  "revoked",
  "no-receipt",
  "wrong-receipt",
] as const)("same-owner conditional transaction: %s", async (mode) => {
  const root = await mkdtemp(join(tmpdir(), "move-owner-"));
  const db = join(root, "tasks.sqlite"),
    namespace = join(root, "owner.sqlite");
  const f = fixture();
  let moves = 0;
  let queries = 0;
  const sourceOpen = vi.spyOn(f.deps.source, "open"),
    remove = vi.spyOn(f.deps.source, "remove"),
    create = vi.spyOn(f.deps.destination, "open");
  const grants = workspaceTransferGrants(plan);
  const owner: AtomicMoveOwner = {
    ownerId: "local",
    capability: "atomic-versioned-move-v1",
    async move(claim, leases, signal) {
      signal.throwIfAborted();
      moves++;
      expect(leases.remove).toEqual({ role: "remove", id: "remove-only" });
      const race = new DatabaseSync(namespace);
      try {
        if (mode === "changed-content")
          race.exec("UPDATE files SET version='modified' WHERE path='from'");
        if (mode === "swapped-source")
          race.exec("UPDATE files SET identity='different' WHERE path='from'");
        if (mode === "destination-race")
          race.exec("INSERT INTO files VALUES('to','other','unrelated')");
      } finally {
        race.close();
      }
      if (mode === "no-receipt") throw new Error("lost before delivery");
      const store = new DatabaseSync(namespace);
      try {
        store.exec("BEGIN IMMEDIATE");
        const result = store
          .prepare(
            `UPDATE files SET path=? WHERE path=? AND identity=? AND version=? AND NOT EXISTS(SELECT 1 FROM files WHERE path=?)`,
          )
          .run(
            claim.destination.path,
            claim.source.path,
            claim.source.fileId,
            claim.source.version,
            claim.destination.path,
          );
        const proof = {
          claim,
          receiptId: randomUUID(),
          outcome: result.changes === 1 ? "moved" : "retained",
        };
        store
          .prepare("INSERT INTO receipts VALUES(?,?)")
          .run(claim.operationId, JSON.stringify(proof));
        store.exec("COMMIT");
        throw new Error("dropped after durable commit");
      } finally {
        store.close();
      }
    },
    async status(claim) {
      queries++;
      const store = new DatabaseSync(namespace);
      try {
        const row = store.prepare("SELECT proof FROM receipts WHERE id=?").get(claim.operationId);
        if (!row) return "unknown";
        const proof = JSON.parse(String(row.proof));
        if (mode === "wrong-receipt") proof.claim.source.fileId = "other";
        return proof as AtomicMoveStatus;
      } finally {
        store.close();
      }
    },
  };
  try {
    const seed = new DatabaseSync(namespace);
    try {
      seed.exec(
        "CREATE TABLE files(path TEXT PRIMARY KEY,identity TEXT,version TEXT);CREATE TABLE receipts(id TEXT PRIMARY KEY,proof TEXT)",
      );
      seed.prepare("INSERT INTO files VALUES('from','original',?)").run(version);
    } finally {
      seed.close();
    }
    const permissions = mode === "no-removal" ? [grants.read, grants.write] : Object.values(grants);
    if (mode === "revoked")
      vi.spyOn(f.pair, "authorizeRemoval").mockImplementation(async () => {
        f.revoke.abort();
        return { role: "remove", id: "remove" };
      });
    const stale = await open(db, async (sql, access) => {
      const task = await setup(sql, access, permissions);
      const run = runBoundWorkspaceTransfer(
        plan,
        task,
        { ...f.deps, sql, access, ...(mode === "unqualified" ? {} : { atomicMove: owner }) },
        f.cancel.signal,
      );
      if (["no-removal", "unqualified", "revoked"].includes(mode)) {
        await expect(run).rejects.toThrow();
        expect(moves).toBe(0);
        return;
      }
      expect(await run).toEqual({ status: "publicationUncertain" });
      expect(moves).toBe(1);
      return task;
    });
    if (stale)
      await open(db, async (sql, access) => {
        const next = { turnId: "next", sessionEpoch: "next" };
        const resumed = await Effect.runPromise(
          access.resume({ ...stale, ...next, grants: permissions }),
        );
        const task = {
          ...stale,
          ...next,
          handle: resumed.handle!,
          revision: resumed.revision,
          nativeTurnId: "next",
        };
        await Effect.runPromise(access.bind(task));
        const run = () =>
          runBoundWorkspaceTransfer(
            plan,
            task,
            { ...f.deps, sql, access, atomicMove: owner },
            f.cancel.signal,
          );
        const unknown = ["no-receipt", "wrong-receipt"].includes(mode);
        const result = await run();
        expect(result.status).toBe(
          unknown ? "publicationUncertain" : mode === "lost-ack" ? "moved" : "retained",
        );
        expect(await run()).toEqual(result);
        expect(queries).toBe(unknown ? 2 : 1);
        expect(moves).toBe(1);
      });
    const files = new DatabaseSync(namespace);
    try {
      const rows = files.prepare("SELECT path,identity,version FROM files ORDER BY path").all();
      if (mode === "lost-ack" || mode === "wrong-receipt")
        expect(rows).toEqual([{ path: "to", identity: "original", version }]);
      else {
        expect(rows[0]).toEqual({
          path: "from",
          identity: mode === "swapped-source" ? "different" : "original",
          version: mode === "changed-content" ? "modified" : version,
        });
        if (mode === "destination-race")
          expect(rows[1]).toEqual({ path: "to", identity: "other", version: "unrelated" });
        else expect(rows).toHaveLength(1);
      }
    } finally {
      files.close();
    }
    expect(sourceOpen).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(["removed", "retained"] as const)(
  "reconciles an uncertain cross-owner removal by receipt only: %s",
  async (outcome) => {
    const f = fixture();
    const remove = vi.spyOn(f.deps.source, "remove").mockRejectedValue(new Error("lost"));
    expect((await f.run({ operation: "move" })).status).toBe("removalUncertain");
    const receipt = f.state.receipt!;
    expect(remove.mock.calls[0]?.[3]).toEqual(receipt);
    f.deps.source.reconcileRemoval = async (source, prior) => {
      expect(source).toEqual(f.request.source);
      expect(prior).toEqual(receipt);
      return outcome;
    };
    const result = await f.run({ operation: "move" });
    expect(result.status).toBe(outcome === "removed" ? "moved" : "bothCopies");
    expect(await f.run({ operation: "move" })).toEqual(result);
    expect(remove).toHaveBeenCalledOnce();
    expect(f.state.offsets).toEqual([0]);
  },
);
