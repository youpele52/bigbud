import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { makeWorkspaceOwnerCreateLease } from "./WorkspaceOwner.lease.ts";
import { executeWorkspaceOwner } from "./WorkspaceOwner.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
const signal = new AbortController().signal;
const task = {
  backendId: "backend",
  handle: "grant",
  revision: 2,
  threadId: "thread",
  turnId: "turn",
  taskId: "task",
  nativeThreadId: "native",
  nativeTurnId: "native-turn",
  sessionEpoch: "epoch",
};
const bytes = Buffer.from("proposed content");
const action = { kind: "create", bytes } as const;
function grant(root: string, rootIdentity: string, leaf: string): Grant {
  return {
    operation: "create",
    destination: Schema.decodeUnknownSync(WorkspaceDestination)({
      scope: "file",
      id: "new",
      owner: {
        bindingRevision: 1,
        backendId: task.backendId,
        hostIdentity: "host",
        accountIdentity: "account",
        executionTargetId: "local",
        platform: process.platform,
      },
      revision: 1,
      canonicalRoot: root,
      rootIdentity,
      suffix: [leaf],
      leafIdentity: null,
    }),
  };
}

it("does not reinterpret edit, inspect, an existing file or a nested name as create authority", async () => {
  const authorized = grant("/fixture", "identity", "new");
  const use = vi.fn();
  const factory = makeWorkspaceOwnerCreateLease(async () => undefined);
  for (const invalid of [
    { ...authorized, operation: "edit" },
    { ...authorized, operation: "inspect" },
    { ...authorized, destination: { ...authorized.destination, leafIdentity: "existing" } },
    grant("/fixture", "identity", "sibling/new"),
  ]) {
    expect(await factory(invalid, task, signal, use)).toMatchObject({ kind: "denied" });
  }
  expect(use).not.toHaveBeenCalled();
});

it.runIf((process.platform === "darwin" || process.platform === "linux") && !!binaryPath)(
  "publishes only the approved absent leaf, never overwriting or guessing a new path",
  async () => {
    if (!binaryPath) throw new Error("agent binary required");
    const root = await realpath(await mkdtemp(join(tmpdir(), "scoped-create-")));
    const connection = RemoteAgentConnection.local({ binaryPath });
    try {
      const { agentEpoch } = await connection.handshake();
      expect(connection.supportsCapability("workspace.scoped-create")).toBe(true);
      const stat = await lstat(root, { bigint: true });
      const rootIdentity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
      const submit = async (
        leaf: string,
        beforePublish?: () => Promise<boolean>,
        lifetime = signal,
      ) => {
        let calls = 0;
        const factory = makeWorkspaceOwnerCreateLease(async (_grant, _task, _abort, binding) => {
          if (++calls === 2 && beforePublish && !(await beforePublish())) return;
          return { agentEpoch, connection, binding, leafIdentity: null };
        });
        return factory(grant(root, rootIdentity, leaf), task, lifetime, async (lease) => {
          expect(
            await executeWorkspaceOwner(
              lease,
              lease.binding,
              { kind: "replace", expectedVersion: "old", bytes },
              signal,
            ),
          ).toMatchObject({ kind: "denied" });
          const result = await executeWorkspaceOwner(lease, lease.binding, action, signal);
          expect(await executeWorkspaceOwner(lease, lease.binding, action, signal)).toMatchObject({
            kind: "denied",
          });
          return result;
        });
      };
      await writeFile(join(root, "original"), "untouched");
      expect(await submit("proposal")).toEqual({
        kind: "written",
        version: createHash("sha256").update(bytes).digest("hex"),
      });
      expect(await readFile(join(root, "proposal"))).toEqual(bytes);
      expect(await submit("original")).toMatchObject({ reason: "conflict" });
      expect(
        await submit("race", async () => {
          await writeFile(join(root, "race"), "winner");
          return true;
        }),
      ).toMatchObject({ reason: "conflict" });
      expect(await readFile(join(root, "race"), "utf8")).toBe("winner");
      expect(
        await submit("link", async () => {
          await symlink("original", join(root, "link"));
          return true;
        }),
      ).toMatchObject({ kind: "denied" });
      expect(await readFile(join(root, "original"), "utf8")).toBe("untouched");
      const original = connection.request.bind(connection);
      let loseStage = false;
      const stages = vi
        .spyOn(connection, "request")
        .mockImplementation(async (frame, match, abort) => {
          const reply = await original(frame, match, abort);
          if (frame.type === "scopedCreateStageRequest" && loseStage)
            throw new Error("lost stage acknowledgement");
          return reply;
        });
      // More than the owner's sixteen slots: revocation must synchronously reclaim each stage.
      for (let index = 0; index < 18; index++) {
        expect(await submit("revoked", async () => false)).toMatchObject({
          kind: "denied",
          reason: "stale",
        });
      }
      const controller = new AbortController();
      expect(
        await submit(
          "cancelled",
          async () => {
            controller.abort();
            return new Promise<boolean>(() => {});
          },
          controller.signal,
        ),
      ).toMatchObject({ kind: "denied", reason: "cancelled" });
      loseStage = true;
      expect(await submit("unacknowledged")).toMatchObject({ kind: "denied", reason: "failed" });
      expect(stages.mock.calls).toHaveLength(40);
      for (let index = 0; index < 40; index += 2) {
        const [stage] = stages.mock.calls[index]!;
        const [release, , cleanup] = stages.mock.calls[index + 1]!;
        if (
          stage.type !== "scopedCreateStageRequest" ||
          release.type !== "scopedCreateReleaseRequest"
        )
          throw new Error("expected stage and release only");
        expect(release.value).toMatchObject({
          stageRequestId: stage.value.requestId,
          agentEpoch,
          revision: stage.value.revision,
          bindingDigest: stage.value.bindingDigest,
          sha256: stage.value.sha256,
        });
        expect(release.value.handle).toHaveLength(index === 38 ? 0 : 64);
        expect(cleanup?.aborted).toBe(false);
      }
      stages.mockRestore();
      expect((await readdir(root)).toSorted()).toEqual(["link", "original", "proposal", "race"]);
      const request = connection.request.bind(connection);
      const calls = vi
        .spyOn(connection, "request")
        .mockImplementation(async (frame, match, abort) => {
          const reply = await request(frame, match, abort);
          if (frame.type === "scopedCreatePublishRequest") throw new Error("lost acknowledgement");
          return reply;
        });
      expect(await submit("uncertain")).toEqual({ kind: "outcome-unknown" });
      expect(await readFile(join(root, "uncertain"))).toEqual(bytes);
      expect(calls.mock.calls.map(([frame]) => frame.type)).toEqual([
        "scopedCreateStageRequest",
        "scopedCreatePublishRequest",
      ]);
      calls.mockRestore();
    } finally {
      await connection.closeConfirmed();
      await rm(root, { recursive: true, force: true });
    }
  },
);
