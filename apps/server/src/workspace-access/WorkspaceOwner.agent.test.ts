import { lstat, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import {
  executeAuthenticatedWorkspaceRead,
  type VerifiedReadOwner,
} from "./WorkspaceOwner.agent.ts";
import { executeWorkspaceOwner, type WorkspaceOwnerBinding } from "./WorkspaceOwner.ts";
import {
  makeWorkspaceOwnerReadLease,
  makeWorkspaceOwnerDirectoryLease,
} from "./WorkspaceOwner.lease.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Schema from "effect/Schema";

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const signal = new AbortController().signal;
const binding: WorkspaceOwnerBinding = {
  backend: "local",
  hostId: "local",
  accountId: "account",
  generation: 1,
  leaseId: "grant",
  revision: 2,
  taskRevision: 3,
  canonicalRoot: "/fixture",
  rootIdentity: "root",
  relativePath: "file",
};
const read = { kind: "read", maxBytes: 7 } as const;

it("does not dispatch on missing trust, absent negotiation or SSH", async () => {
  const authorize = vi.fn(async () => undefined);
  expect(await executeAuthenticatedWorkspaceRead(binding, read, authorize, signal)).toMatchObject({
    reason: "stale",
  });
  expect(
    await executeAuthenticatedWorkspaceRead(
      { ...binding, backend: "ssh" },
      read,
      authorize,
      signal,
    ),
  ).toMatchObject({ reason: "unsupported" });
  expect(authorize).toHaveBeenCalledTimes(1);
  const request = vi.fn();
  const connection = {
    request,
    supportsCapability: () => false,
  } as unknown as RemoteAgentConnection;
  expect(
    await executeAuthenticatedWorkspaceRead(
      binding,
      read,
      async () => ({ binding, connection, agentEpoch: "1", leafIdentity: "leaf" }),
      signal,
    ),
  ).toMatchObject({ reason: "unsupported" });
  expect(request).not.toHaveBeenCalled();
});

async function identity(path: string) {
  const stat = await lstat(path, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

it.runIf((process.platform === "darwin" || process.platform === "linux") && !!binaryPath)(
  "reads through a dedicated agent and rejects swaps, oversize, wrong identities and revoked access",
  async () => {
    if (!binaryPath) throw new Error("agent binary required");
    const root = await realpath(await mkdtemp(join(tmpdir(), "scoped-owner-")));
    const path = join(root, "file");
    const connection = RemoteAgentConnection.local({ binaryPath });
    try {
      await writeFile(path, "example");
      const hello = await connection.handshake();
      expect(connection.supportsCapability("workspace.scoped-read")).toBe(true);
      const target = { ...binding, canonicalRoot: root, rootIdentity: await identity(root) };
      const owner: VerifiedReadOwner = {
        binding: target,
        connection,
        agentEpoch: hello.agentEpoch,
        leafIdentity: await identity(path),
      };
      const authorize = async () => owner;
      const task = {
        backendId: "backend",
        handle: target.leaseId,
        revision: target.taskRevision,
        threadId: "thread",
        turnId: "turn",
        taskId: "task",
        nativeThreadId: "native",
        nativeTurnId: "native-turn",
        sessionEpoch: "epoch",
      };
      const grant: Grant = {
        operation: "inspect",
        destination: Schema.decodeUnknownSync(WorkspaceDestination)({
          scope: "file",
          id: "file",
          owner: {
            bindingRevision: target.generation,
            backendId: task.backendId,
            hostIdentity: target.hostId,
            accountIdentity: target.accountId,
            executionTargetId: "local",
            platform: process.platform,
          },
          revision: target.revision,
          canonicalRoot: root,
          rootIdentity: target.rootIdentity,
          suffix: ["file"],
          leafIdentity: owner.leafIdentity,
        }),
      };
      await mkdir(join(root, "child"));
      await writeFile(join(root, "child", "private"), "not an immediate child");
      await symlink("child", join(root, "alias"));
      const directory: Grant = {
        operation: "list",
        destination: {
          ...grant.destination,
          scope: "subtree",
          suffix: [],
          leafIdentity: target.rootIdentity,
        },
      };
      const withDirectory = makeWorkspaceOwnerDirectoryLease(
        async (_grant, _task, _abort, expected) => ({
          ...owner,
          binding: expected,
          leafIdentity: target.rootIdentity,
        }),
      );
      const list = (maxEntries: number) =>
        withDirectory(directory, task, signal, async (lease) => {
          expect(await executeWorkspaceOwner(lease, lease.binding, read, signal)).toMatchObject({
            kind: "denied",
          });
          return executeWorkspaceOwner(lease, lease.binding, { kind: "list", maxEntries }, signal);
        });
      expect(
        await withDirectory(grant, task, signal, async () => {
          throw new Error("must not list a file grant");
        }),
      ).toMatchObject({ kind: "denied" });
      expect(await list(257)).toMatchObject({ kind: "denied" });
      expect(await list(1)).toMatchObject({ kind: "list", truncated: true });
      expect(await list(10)).toEqual({
        kind: "list",
        truncated: false,
        entries: [
          { name: "child", kind: "directory", identity: await identity(join(root, "child")) },
          { name: "file", kind: "file", identity: owner.leafIdentity },
        ],
      });
      const result = await makeWorkspaceOwnerReadLease(authorize)(
        grant,
        task,
        signal,
        async (lease) => {
          const first = await executeWorkspaceOwner(lease, target, read, signal);
          expect(await executeWorkspaceOwner(lease, target, read, signal)).toMatchObject({
            kind: "denied",
          });
          return first;
        },
      );
      expect(result.kind).toBe("read");
      if (result.kind === "read") expect(Buffer.from(result.bytes).toString()).toBe("example");
      expect(
        await executeAuthenticatedWorkspaceRead(
          target,
          { kind: "search", maxBytes: 7, literal: "amp" },
          authorize,
          signal,
        ),
      ).toMatchObject({ kind: "search", byteOffset: 2 });
      expect(
        await executeAuthenticatedWorkspaceRead(
          target,
          { ...read, maxBytes: 6 },
          authorize,
          signal,
        ),
      ).toMatchObject({ kind: "denied" });
      for (const change of [{ leafIdentity: "wrong" }, { agentEpoch: "old" }]) {
        expect(
          await executeAuthenticatedWorkspaceRead(
            target,
            read,
            async () => ({ ...owner, ...change }),
            signal,
          ),
        ).toMatchObject({ kind: "denied" });
      }
      const wrong = { ...target, rootIdentity: "other" };
      expect(
        await executeAuthenticatedWorkspaceRead(
          wrong,
          read,
          async () => ({ ...owner, binding: wrong }),
          signal,
        ),
      ).toMatchObject({ kind: "denied" });
      const requests = vi.spyOn(connection, "request");
      let calls = 0;
      expect(
        await executeAuthenticatedWorkspaceRead(
          target,
          read,
          async () => (++calls === 1 ? owner : undefined),
          signal,
        ),
      ).toMatchObject({ kind: "denied" });
      expect(requests).toHaveBeenCalledTimes(1);
      calls = 0;
      expect(
        await executeAuthenticatedWorkspaceRead(
          target,
          read,
          async () => {
            if (++calls === 2) {
              await rename(path, join(root, "old"));
              await writeFile(path, "outside");
            }
            return owner;
          },
          signal,
        ),
      ).toMatchObject({ kind: "denied" });
      expect(requests.mock.calls.map(([frame]) => frame.type)).toEqual([
        "scopedReadBindRequest",
        "scopedReadBindRequest",
        "scopedReadRequest",
      ]);
    } finally {
      await connection.closeConfirmed();
      await rm(root, { recursive: true, force: true });
    }
  },
);
