import { createHash } from "node:crypto";
import { Effect, Option } from "effect";
import { onTestFinished, vi } from "vitest";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { RemoteAgentConnectionPool } from "../remote-agent/remoteAgentConnectionPool.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import {
  makeWorkspaceRemoteChannel,
  type WorkspaceRemoteMetadata,
} from "./WorkspaceRemoteChannel.ts";

export const target = "ssh:host=fixture&transport=agent";
const backendId = "backend";
const identity = {
  hostIdentity: `machine-v1:${"a".repeat(64)}`,
  accountIdentity: "uid:1002",
  platform: "linux",
} as const;
export const runtime = {
  generation: "gen-1",
  version: "1.0.0",
  sha256: "a".repeat(64),
  buildDigest: "fixture-build",
  targetTriple: "x86_64-unknown-linux-gnu",
  origin: "managed" as const,
  binaryPath: `/root/bin/1.0.0/${"a".repeat(64)}/bigbud-remote-agent`,
  statePath: "/root/runtimes/gen-1",
  socketPath: "/root/runtimes/gen-1/supervisor.sock",
  logPath: "/root/runtimes/gen-1/supervisor.log",
};
export const request = {
  target: { alias: "fixture" },
  path: "/project/leaf",
  scope: "file",
} as const;
const handle = "a".repeat(64);
export const content = new TextEncoder().encode("fixture");
export const sha256 = createHash("sha256").update(content).digest("hex");
export const capabilities = [
  "workspace.scoped-only",
  "workspace.scoped-metadata",
  "workspace.scoped-read",
  "workspace.scoped-create",
];

export function fixture(caps = capabilities) {
  const calls: string[] = [];
  const state = {
    epoch: "epoch-1",
    connectionId: "conn-1",
    account: identity.accountIdentity as string,
    removed: false,
    missing: false,
    ownerConnected: true,
    childEpoch: "child-epoch",
    childDigest: runtime.buildDigest,
  };
  const selected = async () => ({
    runtime,
    expectedEpoch: state.epoch,
    connectionId: state.connectionId,
  });
  const closeChild = vi.fn();
  const failures = new Map<boolean, Set<() => void>>();
  const connection = (child: boolean) => {
    const listeners = new Set<() => void>();
    failures.set(child, listeners);
    return {
      handshake: async () => ({
        protocolMajor: 1,
        protocolMinor: 12,
        agentVersion: runtime.version,
        buildDigest: child ? state.childDigest : runtime.buildDigest,
        os: "linux",
        architecture: "x86_64",
        agentInstanceId: child ? "scoped-123" : "instance",
        agentEpoch: child ? state.childEpoch : state.epoch,
        capabilities: (child ? caps : ["workspace.files"]).map((name) => ({
          name,
          major: 1,
          minor: 0,
        })),
        maxFrameBytes: 1048576,
        maxOperationOutputBytes: 1048576,
        maxJournalBytes: child ? 0 : 1048576,
      }),
      supportsCapability: (name: string) => child && caps.includes(name),
      close: child ? closeChild : () => {},
      onFailure: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      request: async (frame: RemoteAgentFrame) => {
        if (!child) throw new Error("Shared supervisor cannot serve scoped requests");
        calls.push(frame.type);
        if (frame.type === "scopedMetadataRequest") {
          const { requestId, agentEpoch, scope } = frame.value;
          return {
            type: "scopedMetadataResponse",
            value: {
              requestId,
              agentEpoch,
              scope,
              ...identity,
              canonicalRoot: scope ? "/project" : "",
              rootIdentity: scope ? "1:2:3" : "",
              leaf: scope ? "leaf" : "",
              leafIdentity: scope ? "1:3:4" : "",
              absent: false,
              errorCode: "",
            },
          };
        }
        if (frame.type === "scopedReadBindRequest" || frame.type === "scopedReadRequest") {
          const bind = frame.type === "scopedReadBindRequest";
          return {
            type: "scopedReadResponse",
            value: {
              requestId: frame.value.requestId,
              bindingDigest: frame.value.bindingDigest,
              handle,
              content: bind ? new Uint8Array() : content,
              sha256: bind ? "" : sha256,
              errorCode: "",
            },
          };
        }
        if (
          frame.type === "scopedCreateStageRequest" ||
          frame.type === "scopedCreatePublishRequest"
        ) {
          return {
            type: "scopedCreateResponse",
            value: {
              requestId: frame.value.requestId,
              bindingDigest: frame.value.bindingDigest,
              handle,
              sha256,
              published: frame.type === "scopedCreatePublishRequest",
              errorCode: "",
            },
          };
        }
        if (frame.type === "scopedPublicationRequest" && frame.value.action === "status") {
          const { requestId, publicationId, version, size } = frame.value;
          return {
            type: "scopedPublicationResponse",
            value: { requestId, publicationId, version, size, status: "confirmed" },
          };
        }
        throw new Error("Unscoped operation");
      },
    } as unknown as RemoteAgentConnection;
  };
  const create = vi.fn(async () => connection(false));
  const openChild = vi.fn(async () => ({
    connection: connection(true),
    current: () => state.ownerConnected,
  }));
  const pool = new RemoteAgentConnectionPool({ create, resolveBinding: selected });
  const metadata: WorkspaceRemoteMetadata = {
    identity: () => Effect.succeed({ ...identity, accountIdentity: state.account }),
    inspect: (_, probe) =>
      Effect.succeed({
        owner: probe.owner,
        scope: probe.scope,
        canonicalRoot: "/project",
        rootIdentity: "1:2:3",
        suffix: ["leaf"],
        leafIdentity: state.missing ? null : "1:3:4",
      }),
  };
  const channel = makeWorkspaceRemoteChannel({
    backendId,
    bindings: { getBinding: selected },
    metadata,
    saved: () => (state.removed ? Effect.fail("untrusted") : Effect.succeed(target)),
    poolFor: () => pool,
    openChild,
  });
  onTestFinished(() => {
    channel.close();
    pool.closeAll();
  });
  const resolver = makeWorkspaceDestinationResolver({
    ...channel,
    local: {
      backendId,
      executionTargetId: "local",
      hostIdentity: "local",
      accountIdentity: "local",
      platform: "linux",
      bindingRevision: 1,
    },
    projects: { getById: () => Effect.succeed(Option.none()) },
    catalog: {
      getStartupProjectCatalog: () =>
        Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
      getProjectWorktreePaths: ({ projectId }) =>
        Effect.succeed({ projectId, truncated: false, worktreePaths: [] }),
    },
  });
  return {
    state,
    selected,
    channel,
    metadata,
    resolver,
    pool,
    create,
    calls,
    openChild,
    closeChild,
    fail: (child: boolean) => {
      for (const fn of failures.get(child) ?? []) fn();
    },
  };
}
