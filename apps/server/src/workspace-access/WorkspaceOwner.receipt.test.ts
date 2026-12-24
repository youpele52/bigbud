import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { openWorkspaceCopyWriter, WORKSPACE_COPY_CHUNK_BYTES } from "./WorkspaceOwner.copy.ts";
import { publishApprovedWorkspaceFile } from "./WorkspaceOwner.create.ts";
import {
  queryWorkspacePublication,
  supportsRetirement,
  supportsWorkspacePublication,
} from "./WorkspaceOwner.receipt.ts";
import type { WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const live = it.runIf(
  !!binaryPath && (process.platform === "darwin" || process.platform === "linux"),
);
const signal = new AbortController().signal;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function start(root: string, state?: string) {
  if (!binaryPath) throw new Error("agent binary required");
  const connection = RemoteAgentConnection.local({
    binaryPath,
    args: ["--ephemeral"],
    env: { HOME: root, TMPDIR: root, ...(state ? { BIGBUD_SCOPED_PUBLICATION_DIR: state } : {}) },
  });
  try {
    const { agentEpoch } = await connection.handshake();
    return { agentEpoch, connection };
  } catch (error) {
    await connection.closeConfirmed();
    throw error;
  }
}

live.each(["create", "copy"] as const)(
  "recovers %s by original receipt after losing the ACK and restarting the owner",
  async (kind) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "receipt-owner-")));
    try {
      const state = join(root, "state");
      await mkdir(state, { mode: 0o700 });
      const stat = await lstat(root, { bigint: true });
      const publicationId = randomBytes(32).toString("hex");
      const binding: WorkspaceOwnerBinding = {
        publicationId,
        backend: "local",
        hostId: "host",
        accountId: `uid:${process.geteuid?.()}`,
        generation: 1,
        leaseId: "grant",
        revision: 2,
        taskRevision: 7,
        canonicalRoot: root,
        rootIdentity: `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`,
        relativePath: "approved",
      };
      const path = join(root, binding.relativePath);
      const bytes = randomBytes(kind === "create" ? 100 : 2 * WORKSPACE_COPY_CHUNK_BYTES + 44);
      const version = hash(bytes),
        size = bytes.length;
      const first = await start(root, state);
      try {
        expect(supportsWorkspacePublication(first.connection)).toBe(true);
        let sent = 0;
        const request = first.connection.request.bind(first.connection);
        vi.spyOn(first.connection, "request").mockImplementation(async (frame, match, abort) => {
          const result = await request(frame, match, abort);
          if (frame.type === "scopedPublicationRequest" && frame.value.action === "publish") {
            sent++;
            throw new Error("dropped acknowledgement");
          }
          return result;
        });
        const authorize = async () => ({ ...first, binding, leafIdentity: null });
        if (kind === "create")
          expect(await publishApprovedWorkspaceFile(binding, bytes, authorize, signal)).toEqual({
            kind: "outcome-unknown",
          });
        else {
          const writer = await openWorkspaceCopyWriter(
            binding,
            authorize,
            signal,
            { size, version },
            "stage",
          );
          for (let i = 0; i < size; i += WORKSPACE_COPY_CHUNK_BYTES)
            await writer.write(i, bytes.subarray(i, i + WORKSPACE_COPY_CHUNK_BYTES));
          expect(await writer.publish({ offset: size, digest: version })).toEqual({
            kind: "outcome-unknown",
          });
          await writer.close();
        }
        expect(sent).toBe(1);
      } finally {
        await first.connection.closeConfirmed();
      }
      expect(hash(await readFile(path))).toBe(version);
      const second = await start(root, state);
      try {
        expect(second.agentEpoch).not.toBe(first.agentEpoch);
        const query = (
          changes: Partial<WorkspaceOwnerBinding> = {},
          digest = version,
          length = size,
          id = publicationId,
        ) =>
          queryWorkspacePublication(
            { ...second, binding: { ...binding, ...changes } },
            id,
            digest,
            length,
            signal,
          );
        expect(await query()).toBe("confirmed");
        // Same content is not proof; neither is an unrelated invocation's success.
        expect(await query({ publicationId: "a".repeat(64) }, version, size, "a".repeat(64))).toBe(
          "unknown",
        );
        for (const changed of [
          { hostId: "another" },
          { accountId: "uid:123456" },
          { revision: 5 },
          { taskRevision: 8 },
          { canonicalRoot: "/other" },
          { rootIdentity: "1:2:3" },
          { relativePath: "other" },
        ])
          expect(await query(changed)).toBe("unknown");
        expect(await query({}, "f".repeat(64))).toBe("unknown");
        expect(await query({}, version, size + 1)).toBe("unknown");
        await rm(path);
        expect(await query({ generation: 3, leaseId: "fresh" })).toBe("confirmed");
        if (kind === "create") {
          // Even if a caller violates the no-retry rule, the native fence won't republish.
          const authorize = async () => ({ ...second, binding, leafIdentity: null });
          expect(await publishApprovedWorkspaceFile(binding, bytes, authorize, signal)).toEqual({
            kind: "written",
            version,
          });
          await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
        }
        const journal = await readFile(join(state, ".bigbud-scoped-publications-v1"));
        for (const value of [
          "grant",
          publicationId,
          version,
          path,
          binding.relativePath,
          bytes.subarray(0, 32),
        ])
          expect(journal.includes(value)).toBe(false);
      } finally {
        await second.connection.closeConfirmed();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

live("does not negotiate receipts without a private pinned state directory", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "receipt-private-")));
  try {
    const shared = join(root, "shared"),
      alias = join(root, "alias"),
      privateDir = join(root, "private");
    await mkdir(shared);
    await chmod(shared, 0o755);
    await mkdir(privateDir, { mode: 0o700 });
    await symlink(privateDir, alias);
    await writeFile(join(privateDir, ".bigbud-scoped-publications-v1"), "invalid", { mode: 0o600 });
    for (const path of [undefined, shared, alias, privateDir]) {
      const owner = await start(root, path);
      try {
        expect(supportsWorkspacePublication(owner.connection)).toBe(false);
      } finally {
        await owner.connection.closeConfirmed();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

live(
  "fences an old ticket against a freshly staged replay after duplicate retirement and owner restart",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ticket-")));
    try {
      const dir = join(root, "state");
      await mkdir(dir, { mode: 0o700 });
      const entry = await lstat(root, { bigint: true });
      const bytes = Buffer.from("fixture");
      const version = hash(bytes);
      let ticket = "";
      const binding: WorkspaceOwnerBinding = {
        publicationId: randomBytes(32).toString("hex"),
        backend: "local",
        hostId: "host",
        accountId: `uid:${process.geteuid?.()}`,
        generation: 1,
        leaseId: "lease",
        revision: 2,
        taskRevision: 7,
        canonicalRoot: root,
        rootIdentity: `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`,
        relativePath: "approved",
        bindTicket: async (id) => {
          ticket = id;
        },
      };
      const file = join(root, binding.relativePath);
      const first = await start(root, dir);
      try {
        expect(supportsRetirement(first.connection)).toBe(true);
        expect(
          await publishApprovedWorkspaceFile(
            binding,
            bytes,
            async () => ({ ...first, binding, leafIdentity: null }),
            signal,
          ),
        ).toEqual({ kind: "written", version });
      } finally {
        await first.connection.closeConfirmed();
      }
      expect(ticket).toMatch(/^v2:/u);
      const original = ticket;
      const { publicationId: _id, bindTicket: _bind, ...queryBinding } = binding;
      const second = await start(root, dir),
        third = await start(root, dir);
      try {
        const query = (
          owner: typeof first,
          retire = false,
          change: Partial<WorkspaceOwnerBinding> = {},
        ) =>
          queryWorkspacePublication(
            { ...owner, binding: { ...queryBinding, ...change } },
            original,
            version,
            bytes.length,
            signal,
            retire,
          );
        expect(await query(second, true, { relativePath: "sibling" })).toBe("unknown");
        expect(await query(second)).toBe("confirmed");
        expect(await Promise.all([query(second, true), query(third, true)])).toEqual([
          "retired",
          "retired",
        ]);
        expect(await query(second)).toBe("unknown");
        expect(await readFile(file)).toEqual(bytes);
      } finally {
        await Promise.all([second.connection.closeConfirmed(), third.connection.closeConfirmed()]);
      }
      await rm(file);
      const fresh = await start(root, dir);
      try {
        expect(
          await queryWorkspacePublication(
            { ...fresh, binding: queryBinding },
            original,
            version,
            bytes.length,
            signal,
          ),
        ).toBe("unknown");
        const originalRequest = fresh.connection.request.bind(fresh.connection);
        vi.spyOn(fresh.connection, "request").mockImplementation(async (frame, match, abort) => {
          if (frame.type === "scopedPublicationRequest" && frame.value.action === "publish") {
            const reply = await originalRequest(
              { ...frame, value: { ...frame.value, publicationId: original } },
              match,
              abort,
            );
            expect(reply).toMatchObject({
              type: "scopedPublicationResponse",
              value: { status: "unknown" },
            });
            return reply;
          }
          return originalRequest(frame, match, abort);
        });
        expect(
          await publishApprovedWorkspaceFile(
            binding,
            bytes,
            async () => ({ ...fresh, binding, leafIdentity: null }),
            signal,
          ),
        ).toEqual({ kind: "outcome-unknown" });
        expect(ticket).not.toBe(original);
        await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await fresh.connection.closeConfirmed();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
