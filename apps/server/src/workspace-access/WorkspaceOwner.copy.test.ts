import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdtemp, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import {
  openWorkspaceCopyReader,
  openWorkspaceCopyWriter,
  rebuildWorkspaceCopyPrefix,
  supportsWorkspaceCopy,
  WORKSPACE_COPY_CHUNK_BYTES as part,
  type WorkspaceCopyVersion,
} from "./WorkspaceOwner.copy.ts";
import type { WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const live = it.runIf(
  !!binaryPath && (process.platform === "darwin" || process.platform === "linux"),
);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function id(path: string) {
  const s = await lstat(path, { bigint: true });
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`;
}

it("rejects pre-stream owner minors before sending any copy frame", async () => {
  const request = vi.fn();
  const connection = {
    request,
    supportsCapability: (name: string, minimum = 0) =>
      minimum <= (name === "workspace.scoped-create" ? 1 : 0),
  } as unknown as RemoteAgentConnection;
  const binding: WorkspaceOwnerBinding = {
    backend: "remote-agent",
    hostId: "host",
    accountId: "account",
    generation: 1,
    leaseId: "grant",
    revision: 2,
    taskRevision: 3,
    canonicalRoot: "/root",
    rootIdentity: "1:2:3",
    relativePath: "leaf",
  };
  const signal = new AbortController().signal;
  const owner = { connection, binding, agentEpoch: "epoch" };
  await expect(
    openWorkspaceCopyReader(binding, async () => ({ ...owner, leafIdentity: "1:3:4" }), signal),
  ).rejects.toThrow();
  await expect(
    openWorkspaceCopyWriter(
      binding,
      async () => ({ ...owner, leafIdentity: null }),
      signal,
      { size: 0, version: hash(new Uint8Array()) },
      "stage",
    ),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

async function start(root: string, signal: AbortSignal) {
  if (!binaryPath) throw new Error("agent binary required");
  const connection = RemoteAgentConnection.local({
    binaryPath,
    args: ["--ephemeral"],
    env: { HOME: root, TMPDIR: root },
  });
  try {
    const { agentEpoch } = await connection.handshake();
    expect(supportsWorkspaceCopy(connection, "read")).toBe(true);
    expect(supportsWorkspaceCopy(connection, "create")).toBe(true);
    const binding: WorkspaceOwnerBinding = {
      backend: "local",
      hostId: "host",
      accountId: "account",
      generation: 1,
      leaseId: "grant",
      revision: 2,
      taskRevision: 3,
      canonicalRoot: root,
      rootIdentity: await id(root),
      relativePath: "source",
    };
    const leafIdentity = await id(join(root, "source"));
    const owner = { connection, agentEpoch };
    const source = (expected?: WorkspaceCopyVersion) =>
      openWorkspaceCopyReader(
        binding,
        async () => ({ ...owner, binding, leafIdentity }),
        signal,
        expected,
      );
    const destination = (snapshot: WorkspaceCopyVersion, leaf = "copy") => {
      const target = { ...binding, relativePath: leaf };
      return openWorkspaceCopyWriter(
        target,
        async () => ({ ...owner, binding: target, leafIdentity: null }),
        signal,
        snapshot,
        "stage",
      );
    };
    return { source, destination, connection };
  } catch (error) {
    await connection.closeConfirmed();
    throw error;
  }
}

live(
  "reconstructs a journalled prefix after both agent and reader restart, then publishes exclusively",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "scoped-restart-")));
    const source = randomBytes(4 * part + 77);
    const version = hash(source);
    const signal = new AbortController().signal;
    const journal = join(root, "prefix");
    const output = join(root, "copy");
    try {
      await writeFile(join(root, "source"), source);
      const first = await start(root, signal);
      try {
        const reader = await first.source();
        const writer = await first.destination(reader);
        expect(reader.version).toBe(version);
        expect(reader.size).toBe(source.length);
        expect(await writer.write(0, await reader.read(0, part))).toBe(part);
        const prefix = await writer.attest(part);
        expect(prefix).toEqual(await reader.attest(part));
        await writeFile(
          journal,
          JSON.stringify({ ...prefix, size: reader.size, version: reader.version }),
          { flush: true },
        );
      } finally {
        await first.connection.closeConfirmed();
      }
      await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
      const checkpoint = JSON.parse(await readFile(journal, "utf8"));
      const second = await start(root, signal);
      try {
        const badReader = await second.source(checkpoint);
        const badWriter = await second.destination(badReader);
        await expect(
          rebuildWorkspaceCopyPrefix(
            badReader,
            badWriter,
            { ...checkpoint, digest: "0".repeat(64) },
            signal,
          ),
        ).rejects.toThrow();
        const reader = await second.source(checkpoint);
        const writer = await second.destination(reader);
        let prefix = await rebuildWorkspaceCopyPrefix(reader, writer, checkpoint, signal);
        await expect(reader.read(prefix.offset, part + 1)).rejects.toThrow();
        await expect(reader.read(0, part)).rejects.toThrow();
        while (prefix.offset < reader.size) {
          const chunk = await reader.read(prefix.offset, part);
          expect(chunk.byteLength).toBeLessThanOrEqual(part);
          const next = prefix.offset + (await writer.write(prefix.offset, chunk));
          prefix = await writer.attest(next);
          expect(prefix).toEqual(await reader.attest(next));
        }
        await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await writer.publish(prefix)).toEqual({ kind: "written", version });
        expect(await writer.publish(prefix)).toMatchObject({ kind: "denied" });
        await Promise.all([reader.close(), writer.close()]);
        expect(hash(await readFile(output))).toBe(version);
        await expect(second.destination(reader)).rejects.toThrow();
      } finally {
        await second.connection.closeConfirmed();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

live(
  "rejects same-inode changes, cancellation and conflicts and never repeats a lost publication",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "scoped-races-")));
    const controller = new AbortController();
    const input = join(root, "source");
    const bytes = randomBytes(2 * part + 1);
    try {
      await writeFile(input, bytes);
      const agent = await start(root, controller.signal);
      try {
        const original = await agent.source();
        await original.read(0, part);
        await writeFile(input, randomBytes(bytes.length));
        await expect(original.read(part, part)).rejects.toThrow();
        await expect(agent.source(original)).rejects.toThrow();
        const snapshot = { size: bytes.length, version: hash(bytes) };
        const fill = async (leaf: string) => {
          const writer = await agent.destination(snapshot, leaf);
          for (let i = 0; i < bytes.length; i += part)
            await writer.write(i, bytes.subarray(i, i + part));
          return writer;
        };
        const prefix = { offset: bytes.length, digest: snapshot.version };
        const race = await fill("race");
        await writeFile(join(root, "race"), "winner");
        expect(await race.publish(prefix)).toMatchObject({ reason: "conflict" });
        expect(await readFile(join(root, "race"), "utf8")).toBe("winner");
        const lost = await fill("lost");
        const request = agent.connection.request.bind(agent.connection);
        let publications = 0;
        vi.spyOn(agent.connection, "request").mockImplementation(async (frame, match, abort) => {
          const result = await request(frame, match, abort);
          if (frame.type === "scopedCopyStepRequest" && frame.value.action === "publish") {
            publications++;
            throw new Error("lost");
          }
          return result;
        });
        expect(await lost.publish(prefix)).toEqual({ kind: "outcome-unknown" });
        expect(await lost.publish(prefix)).toMatchObject({ kind: "denied" });
        expect(publications).toBe(1);
        expect(hash(await readFile(join(root, "lost")))).toBe(snapshot.version);
        const cancelled = await agent.destination(snapshot, "cancelled");
        await cancelled.write(0, bytes.subarray(0, part));
        controller.abort();
        await cancelled.close();
        await expect(cancelled.write(part, bytes.subarray(part, part * 2))).rejects.toThrow();
        await expect(lstat(join(root, "cancelled"))).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await agent.connection.closeConfirmed();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
