import { createHash } from "node:crypto";
import { expect, vi } from "vitest";
import type {
  WorkspaceTransferCheckpoint,
  WorkspaceTransferDependencies,
  WorkspaceTransferEndpoint,
  WorkspaceTransferReader,
  WorkspaceTransferReceipt,
  WorkspaceTransferRequest,
  WorkspaceTransferStage,
  WorkspaceTransferWriter,
} from "./WorkspaceTransfer.types.ts";
import { runWorkspaceTransfer } from "./WorkspaceTransfer.ts";

export function fixture(size = 13) {
  const request: WorkspaceTransferRequest = {
    taskId: "task",
    transferId: "transfer",
    revision: 1,
    operation: "copy",
    overwrite: "create",
    source: {
      kind: "remote",
      ownerId: "one",
      rootId: "a",
      path: "file",
      fileId: "input",
      version: "v1",
      size,
    },
    destination: {
      kind: "remote",
      ownerId: "two",
      rootId: "b",
      path: "file",
      fileId: "output",
      version: null,
    },
  };
  const source = Buffer.alloc(size, "example");
  const staged = Buffer.alloc(size);
  const cancel = new AbortController();
  const revoke = new AbortController();
  const state: {
    current?: WorkspaceTransferCheckpoint;
    receipt?: WorkspaceTransferReceipt;
    stage?: WorkspaceTransferStage;
    signals: AbortSignal[];
    written: number;
    offsets: number[];
  } = { signals: [], written: 0, offsets: [] };
  const attest = <T extends WorkspaceTransferEndpoint>(
    endpoint: T,
    data: Buffer,
    offset: number,
  ) => ({
    endpoint,
    offset,
    digest: createHash("sha256").update(data.subarray(0, offset)).digest("hex"),
  });
  const reader: WorkspaceTransferReader = {
    async attest(offset) {
      return attest(request.source, source, offset);
    },
    async read(offset, limit) {
      expect(state.written).toBe(offset);
      state.offsets.push(offset);
      return source.subarray(offset, offset + limit);
    },
    close: vi.fn(async () => {}),
  };
  const writer: WorkspaceTransferWriter = {
    async attest(offset) {
      expect(offset).toBeLessThanOrEqual(state.written);
      // A reopened stage ignores any unverified tail from a lost partial write.
      state.written = offset;
      return attest(request.destination, staged, offset);
    },
    async write(offset, bytes) {
      expect(offset).toBe(state.written);
      const count = Math.min(32767, bytes.length);
      staged.set(bytes.subarray(0, count), offset);
      state.written += count;
      return count;
    },
    async publish(prefix) {
      if (!state.stage) throw new Error("missing stage");
      state.receipt = { ...state.stage, ...prefix, publicationId: "published" };
      return state.receipt;
    },
    close: vi.fn(async () => {}),
  };
  const pair: Awaited<ReturnType<WorkspaceTransferDependencies["authority"]["authorize"]>> = {
    read: { role: "read", id: "read-only" },
    write: { role: "write", id: "write-only" },
    revoked: revoke.signal,
    async recheck() {},
    async authorizeRemoval() {
      return { role: "remove", id: "remove-only" };
    },
    async release() {},
  };
  const deps: WorkspaceTransferDependencies = {
    authority: {
      async authorize() {
        return pair;
      },
    },
    source: {
      async open(endpoint, lease, signal) {
        expect([endpoint, lease]).toEqual([request.source, pair.read]);
        state.signals.push(signal);
        return reader;
      },
      async remove(endpoint, lease) {
        expect(endpoint).toEqual(request.source);
        expect(lease.role).toBe("remove");
        return "removed";
      },
    },
    destination: {
      async open(stage, lease, signal) {
        expect([stage.endpoint, lease]).toEqual([request.destination, pair.write]);
        if (state.stage) expect(stage).toEqual(state.stage);
        state.stage = stage;
        state.signals.push(signal);
        return writer;
      },
      async reconcile() {
        return state.receipt ?? "absent";
      },
      discardOwned: vi.fn(async () => {}),
    },
    journal: {
      async exclusive(id, run) {
        expect(id).toBe(request.transferId);
        return run(state.current, async (next) => {
          state.current = structuredClone(next);
        });
      },
    },
    progress: vi.fn(),
  };
  const run = (overrides: Partial<WorkspaceTransferRequest> = {}) =>
    runWorkspaceTransfer({ ...request, ...overrides }, deps, cancel.signal);
  return { request, run, cancel, revoke, source, staged, state, reader, writer, pair, deps };
}
