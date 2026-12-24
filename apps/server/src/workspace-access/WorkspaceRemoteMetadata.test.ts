import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { mkdtemp, realpath, rm, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import {
  encodeDelimitedFrame,
  decodeDelimitedFrame,
} from "../remote-agent/remoteAgentProtocol.codec.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import type { WorkspaceRemoteLease } from "./WorkspaceRemoteLease.ts";

const owner = {
  backendId: "backend",
  executionTargetId: "ssh:host=fixture&transport=agent",
  bindingRevision: 1,
  hostIdentity: `machine-v1:${"a".repeat(64)}`,
  accountIdentity: "uid:1000",
  platform: "linux",
} as const;
const file = { owner, scope: "file", path: "/project/leaf" } as const;
type Reply = Extract<RemoteAgentFrame, { type: "scopedMetadataResponse" }>["value"];
function fixture(override: Partial<Reply> = {}, minor = 1) {
  const requests: RemoteAgentFrame[] = [];
  const current = vi.fn(() => true);
  const connection = {
    supportsCapability: (capability: string, minimumMinor = 0) =>
      minimumMinor <= minor &&
      ["workspace.scoped-only", "workspace.scoped-metadata"].includes(capability),
    request: async (
      frame: RemoteAgentFrame,
      matches: (frame: RemoteAgentFrame) => boolean,
      signal: AbortSignal,
    ) => {
      if (signal.aborted) throw new Error("cancelled");
      const decoded = decodeDelimitedFrame(encodeDelimitedFrame(frame));
      requests.push(decoded);
      if (decoded.type !== "scopedMetadataRequest") throw new Error("unexpected RPC");
      const { scope, agentEpoch, requestId } = decoded.value;
      const reply = decodeDelimitedFrame(
        encodeDelimitedFrame({
          type: "scopedMetadataResponse",
          value: {
            requestId,
            agentEpoch,
            scope,
            hostIdentity: owner.hostIdentity,
            accountIdentity: owner.accountIdentity,
            platform: owner.platform,
            canonicalRoot: scope ? "/project" : "",
            rootIdentity: scope ? "1:2:3" : "",
            leaf: scope === "file" ? "leaf" : "",
            leafIdentity: scope ? (scope === "file" ? "1:3:4" : "1:2:3") : "",
            absent: false,
            errorCode: "",
            ...override,
          },
        }),
      );
      expect(matches(reply)).toBe(!override.requestId);
      return reply;
    },
  } as unknown as RemoteAgentConnection;
  const lease: WorkspaceRemoteLease = {
    connection,
    agentEpoch: "epoch",
    connectionId: "conn",
    current,
    check: () => Effect.succeed(undefined),
  };
  return { lease, requests, current };
}

const pinned = { ...file, rootIdentity: "1:2:3", leafIdentity: "1:3:4" };
it.each([0, 1, 65536])(
  "measures %i bytes with a single pinned metadata frame",
  async (sizeBytes) => {
    const { lease, requests } = fixture({ measurement: { sizeBytes } });
    expect(await Effect.runPromise(workspaceRemoteMetadata.measure(lease, pinned))).toBe(sizeBytes);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      type: "scopedMetadataRequest",
      value: {
        path: file.path,
        scope: "file",
        measure: { rootIdentity: pinned.rootIdentity, leafIdentity: pinned.leafIdentity },
      },
    });
  },
);

it("never falls back to reads for older agents, missing measurements, oversized or changed files", async () => {
  const legacy = fixture({}, 0);
  expect(
    await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.measure(legacy.lease, pinned))),
  ).toBe("offline");
  expect(legacy.requests).toHaveLength(0);
  const measurement = { sizeBytes: 123 };
  for (const change of [
    {},
    { measurement: { sizeBytes: 65537 } },
    { measurement, rootIdentity: "1:3:5" },
    { measurement, leafIdentity: "1:3:5" },
    { measurement, absent: true, leafIdentity: "" },
    { measurement, leaf: "other" },
    { measurement, accountIdentity: "uid:0" },
  ]) {
    const { lease, requests } = fixture(change);
    expect(
      await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.measure(lease, pinned))),
    ).toBe("untrusted");
    expect(requests.map((frame) => frame.type)).toEqual(["scopedMetadataRequest"]);
  }
  const extra = fixture({ measurement });
  expect(
    await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.inspect(extra.lease, file))),
  ).toBe("untrusted");
});

const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;
it.runIf(binaryPath)(
  "measures an unreadable file on the native scoped agent and refuses replacement",
  async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bb-measure-")));
    const connection = RemoteAgentConnection.local({
      binaryPath: binaryPath!,
      args: ["--scoped-workspace"],
      env: { HOME: dir, PATH: "/usr/bin:/bin", LANG: "C" },
    });
    try {
      const { agentEpoch } = await connection.handshake();
      const lease: WorkspaceRemoteLease = {
        connection,
        agentEpoch,
        connectionId: "fixture",
        current: () => true,
        check: () => Effect.succeed(undefined),
        platform: process.platform === "darwin" ? "darwin" : "linux",
      };
      const identity = await Effect.runPromise(workspaceRemoteMetadata.identity(lease));
      const probe = { ...file, owner: { ...owner, ...identity }, path: join(dir, "leaf") };
      await writeFile(probe.path, Buffer.alloc(42), { mode: 0o000 });
      const { rootIdentity, leafIdentity } = await Effect.runPromise(
        workspaceRemoteMetadata.inspect(lease, probe),
      );
      if (!leafIdentity) throw new Error("Missing leaf");
      const measure = workspaceRemoteMetadata.measure(lease, {
        ...probe,
        rootIdentity,
        leafIdentity,
      });
      expect(await Effect.runPromise(measure)).toBe(42);
      await rename(probe.path, join(dir, "previous"));
      await writeFile(probe.path, Buffer.alloc(42));
      expect(await Effect.runPromise(Effect.flip(measure))).toBe("unavailable");
    } finally {
      try {
        await connection.closeConfirmed();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  },
);

it("exchanges identity without a path, then pins that account and host in the metadata frame", async () => {
  const { lease, requests } = fixture();
  const identity = await Effect.runPromise(workspaceRemoteMetadata.identity(lease));
  expect(identity).toEqual({
    hostIdentity: owner.hostIdentity,
    accountIdentity: owner.accountIdentity,
    platform: "linux",
  });
  expect(requests[0]).toMatchObject({
    type: "scopedMetadataRequest",
    value: { agentEpoch: "epoch", scope: "", path: "", hostIdentity: "", accountIdentity: "" },
  });
  expect(await Effect.runPromise(workspaceRemoteMetadata.inspect(lease, file))).toEqual({
    owner,
    scope: "file",
    canonicalRoot: "/project",
    rootIdentity: "1:2:3",
    leafIdentity: "1:3:4",
    suffix: ["leaf"],
  });
  expect(requests[1]).toMatchObject({
    type: "scopedMetadataRequest",
    value: {
      agentEpoch: "epoch",
      scope: "file",
      path: file.path,
      hostIdentity: owner.hostIdentity,
      accountIdentity: owner.accountIdentity,
    },
  });
  expect(
    await Effect.runPromise(
      workspaceRemoteMetadata.inspect(lease, { owner, scope: "subtree", path: "/project" }),
    ),
  ).toMatchObject({ leafIdentity: "1:2:3", suffix: [] });
});

it("requires explicit absence and still pins the exact single create leaf", async () => {
  const { lease } = fixture({ absent: true, leafIdentity: "" });
  expect(await Effect.runPromise(workspaceRemoteMetadata.inspect(lease, file))).toMatchObject({
    suffix: ["leaf"],
    leafIdentity: null,
  });
});

it("rejects replay, changed owners, malformed identities and unexpected response paths", async () => {
  for (const fields of [
    { requestId: "other" },
    { agentEpoch: "other" },
    { hostIdentity: "different" },
    { accountIdentity: "uid:2000" },
    { platform: "darwin" },
    { scope: "subtree" },
    { rootIdentity: "1:0:1" },
    { leafIdentity: "" },
    { leafIdentity: "1:3:0" },
    { absent: true },
    { leaf: "sibling" },
    { leaf: "../leaf" },
    { canonicalRoot: "/elsewhere" },
  ]) {
    const { lease } = fixture(fields);
    expect(await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.inspect(lease, file)))).toBe(
      "untrusted",
    );
  }
});

it("does not return metadata after a lease loss, owner error or unrequested file data", async () => {
  const { lease, current } = fixture();
  current.mockReturnValueOnce(true).mockReturnValue(false);
  expect(await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.inspect(lease, file)))).toBe(
    "offline",
  );
  const error = fixture({ errorCode: "SCOPED_UNAVAILABLE" });
  expect(
    await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.inspect(error.lease, file))),
  ).toBe("unavailable");
  const extra = fixture({ canonicalRoot: "/project" });
  expect(await Effect.runPromise(Effect.flip(workspaceRemoteMetadata.identity(extra.lease)))).toBe(
    "untrusted",
  );
});
