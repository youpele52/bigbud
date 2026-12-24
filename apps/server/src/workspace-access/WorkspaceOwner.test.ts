import { describe, expect, it, vi } from "vitest";
import {
  executeWorkspaceOwner,
  type WorkspaceOwnerBinding,
  type WorkspaceOwnerLease,
  type WorkspaceOwnerOperation,
} from "./WorkspaceOwner";

const binding: WorkspaceOwnerBinding = {
  backend: "remote-agent",
  hostId: "h",
  accountId: "account",
  generation: 2,
  rootIdentity: "root",
  canonicalRoot: "/project",
  relativePath: "dir/file",
  revision: 1,
  taskRevision: 7,
  leaseId: "lease",
};
const signal = new AbortController().signal;
const read = { kind: "read", maxBytes: 8 } as const;

function fixture() {
  const opened: string[] = [];
  const readBounded = vi.fn<WorkspaceOwnerLease["readBounded"]>(async () => {
    opened.push(binding.relativePath);
    return { kind: "read", bytes: Buffer.from("é.file"), version: "1" };
  });
  const publish = vi.fn<NonNullable<WorkspaceOwnerLease["publish"]>>(async () => ({
    kind: "written",
    version: "2",
  }));
  const lease: WorkspaceOwnerLease = {
    binding,
    protocol: 1,
    capabilities: new Set(["read", "search", "create"]),
    readBounded,
    publish,
  };
  return { lease, readBounded, publish, opened };
}

describe("exact workspace owner", () => {
  it("scans only the leased file with literal byte offsets and a hard byte cap", async () => {
    const { lease, opened, readBounded } = fixture();
    const search = { kind: "search", maxBytes: 7, literal: ".f" } as const;
    expect(await executeWorkspaceOwner(lease, binding, search, signal)).toEqual({
      kind: "search",
      byteOffset: 2,
      version: "1",
    });
    expect(opened).toEqual([binding.relativePath]);
    expect(readBounded).toHaveBeenCalledWith(7, signal);
    expect(
      await executeWorkspaceOwner(lease, binding, { ...read, maxBytes: 3 }, signal),
    ).toMatchObject({ kind: "denied" });
    for (const maxBytes of [0, -1, 1.2, NaN, 524289]) {
      expect(
        await executeWorkspaceOwner(lease, binding, { ...read, maxBytes }, signal),
      ).toMatchObject({ reason: "invalid" });
    }
    expect(readBounded).toHaveBeenCalledTimes(2);
  });

  it("does not reach an owner on a sibling, alias, stale session, revision or backend mismatch", async () => {
    const { lease, opened } = fixture();
    const changes: Partial<WorkspaceOwnerBinding>[] = [
      { relativePath: "dir/sibling" },
      { canonicalRoot: "/other" },
      { hostId: "alias" },
      { accountId: "other" },
      { backend: "ssh" },
      { backend: "local" },
      { generation: 3 },
      { rootIdentity: "replacement" },
      { revision: 2 },
      { taskRevision: 8 },
      { leaseId: "old" },
    ];
    for (const change of changes) {
      expect(
        await executeWorkspaceOwner(lease, { ...binding, ...change }, read, signal),
      ).toMatchObject({ reason: "stale" });
    }
    for (const relativePath of [
      "../file",
      "/file",
      "C:/file",
      "dir//file",
      "dir\\file",
      "dir/./file",
      "file\0",
      "file\ud800",
    ]) {
      const target = { ...binding, relativePath };
      expect(
        await executeWorkspaceOwner({ ...lease, binding: target }, target, read, signal),
      ).toMatchObject({ kind: "denied" });
    }
    expect(opened).toEqual([]);
  });

  it("refuses unavailable routes, old protocols and unqualified replacement without fallback", async () => {
    const { lease, publish, opened } = fixture();
    for (const owner of [undefined, { ...lease, protocol: 0 }]) {
      expect(await executeWorkspaceOwner(owner, binding, read, signal)).toMatchObject({
        reason: "unsupported",
      });
    }
    const replace: WorkspaceOwnerOperation = {
      kind: "replace",
      expectedVersion: "1",
      bytes: Buffer.from("update"),
    };
    expect(await executeWorkspaceOwner(lease, binding, replace, signal)).toMatchObject({
      reason: "unsupported",
    });
    expect(publish).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("passes the expected version only to a conditional owner and preserves conflicts", async () => {
    const { lease, publish } = fixture();
    const owner: WorkspaceOwnerLease = { ...lease, capabilities: new Set(["replace"]) };
    const operation = { kind: "replace", expectedVersion: "", bytes: new Uint8Array([1]) } as const;
    expect(await executeWorkspaceOwner(owner, binding, operation, signal)).toMatchObject({
      reason: "invalid",
    });
    publish.mockResolvedValueOnce({ kind: "denied", reason: "conflict" });
    const stale = { ...operation, expectedVersion: "stale" };
    expect(await executeWorkspaceOwner(owner, binding, stale, signal)).toMatchObject({
      reason: "conflict",
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith(stale, signal);
  });

  it("keeps dropped publication acknowledgements uncertain and never retries", async () => {
    const { lease, publish } = fixture();
    const create = { kind: "create", bytes: Buffer.from("new") } as const;
    expect(await executeWorkspaceOwner(lease, binding, create, AbortSignal.abort())).toMatchObject({
      reason: "cancelled",
    });
    publish.mockRejectedValueOnce(new Error("disconnected"));
    expect(await executeWorkspaceOwner(lease, binding, create, signal)).toEqual({
      kind: "outcome-unknown",
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[0].bytes).not.toBe(create.bytes);
  });
});
