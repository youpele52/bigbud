import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { build } from "./remoteAgentAdmission.fixtures.ts";
import { makeProductionScopedWorkspaceOwner } from "./remoteAgentConnection.owner.production.ts";
import { RemoteAgentConnection } from "./remoteAgentConnection.ts";
import { emptyRemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { encodeDelimitedFrame, decodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import type { RemoteAgentHello } from "./remoteAgentProtocol.ts";

const selected = build(1, true);
const { runtime } = selected;
const target = { executionTargetId: "ssh:fixture", runtime };
const registry = {
  ...emptyRemoteAgentRegistry(),
  promotionSequence: 1,
  current: selected.id,
  builds: [selected],
};
const hello: RemoteAgentHello = {
  protocolMajor: 1,
  protocolMinor: 12,
  agentVersion: runtime.version,
  buildDigest: runtime.buildDigest,
  os: "linux",
  architecture: "aarch64",
  agentEpoch: "epoch",
  agentInstanceId: "scoped-1",
  capabilities: [
    "workspace.scoped-only",
    "workspace.scoped-read",
    "workspace.scoped-list",
    "workspace.scoped-create",
    "workspace.scoped-metadata",
  ].map((name) => ({ name, major: 1, minor: name === "workspace.scoped-create" ? 1 : 0 })),
  maxFrameBytes: 1048576,
  maxOperationOutputBytes: 524288,
  maxJournalBytes: 0,
};

function fixture(
  socketPath: string,
  stdout = JSON.stringify(registry),
  capabilities = new Set(["workspace.scopedLease"]),
) {
  const openAgentControl = vi.fn(async (lease: Uint8Array) => ({
    lease,
    phase: "exited",
    kind: "readOnlyStatus",
    exitCode: 0,
    stderr: "",
    stdout,
  }));
  const openAgentProxyLease = vi.fn();
  const openScopedWorkspaceLease = vi.fn(async (lease: Uint8Array) => ({
    lease,
    phase: "listening",
    socketPath,
  }));
  const closeAgentProxyLease = vi.fn(async () => ({ phase: "closed" }));
  const bound = {
    openAgentControl,
    openAgentProxyLease,
    openScopedWorkspaceLease,
    closeAgentProxyLease,
    agentProxyLeaseStatus: async () => ({ phase: "closed" }),
  };
  const descriptorFor = vi.fn(async () => ({
    kind: "alias",
    targetId: "fixture",
    user: "account",
  }));
  const registration = {
    descriptorFor,
    handle: { capabilities, target: () => bound },
  } as unknown as SshOwnerProductionRegistration;
  const owner = makeProductionScopedWorkspaceOwner({ owner: () => registration });
  return { owner, descriptorFor, ...bound };
}

it("rejects older owners before any host operation", async () => {
  const f = fixture("", undefined, new Set());
  await expect(f.owner.openAgentProxy(target)).rejects.toThrow(/refused/);
  expect(f.openAgentControl).not.toHaveBeenCalled();
  expect(f.openAgentProxyLease).not.toHaveBeenCalled();
  expect(f.openScopedWorkspaceLease).not.toHaveBeenCalled();
});

it.each([
  "absent",
  "unapproved",
  "different",
  "quarantined",
  "removing",
  "changed owner",
  "legacy",
] as const)("refuses %s without opening either recipe", async (mode) => {
  const state = { ...registry };
  if (mode === "unapproved") state.builds = [{ ...selected, authenticated: false }];
  if (mode === "quarantined") state.builds = [{ ...selected, health: "quarantined" }];
  if (mode === "removing") state.removal = { id: "fence", controllerId: "owner", startedAt: 1 };
  const f = fixture("", mode === "absent" ? "absent" : JSON.stringify(state));
  if (mode === "changed owner")
    f.descriptorFor.mockResolvedValueOnce({ kind: "alias", targetId: "fixture", user: "changed" });
  const expected =
    mode === "different"
      ? build(2, true).runtime
      : mode === "legacy"
        ? { ...runtime, origin: "legacy-external" as const }
        : runtime;
  await expect(f.owner.openAgentProxy({ ...target, runtime: expected })).rejects.toThrow();
  expect(f.openScopedWorkspaceLease).not.toHaveBeenCalled();
  expect(f.openAgentProxyLease).not.toHaveBeenCalled();
});

it.each([
  "valid",
  "extra",
  "missing",
  "binary",
  "duplicate",
  "generic request",
  "legacy create",
  "receipt",
  "unnegotiated receipt",
  "retire",
  "unnegotiated retire",
] as const)("protects the dedicated socket: %s", async (mode) => {
  const dir = await mkdtemp(join(tmpdir(), "scope-"));
  const path =
    process.platform === "win32" ? `\\\\.\\pipe\\scoped-${randomUUID()}` : join(dir, "s");
  const server = createServer();
  let connection: RemoteAgentConnection | undefined;
  let socket: Socket | undefined;
  try {
    server.listen(path);
    await once(server, "listening");
    const accepted = once(server, "connection");
    const f = fixture(path);
    connection = await RemoteAgentConnection.ssh({ ...target, owner: f.owner });
    socket = (await accepted)[0] as Socket;
    expect(f.openAgentControl).toHaveBeenCalledWith(expect.any(Uint8Array), {
      kind: "readOnlyStatus",
    });
    expect(f.openScopedWorkspaceLease).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      runtime,
      createHash("sha256").update(JSON.stringify(registry)).digest("hex"),
    );
    expect(f.openAgentProxyLease).not.toHaveBeenCalled();
    const client = once(socket, "data");
    const handshake = connection.handshake();
    expect(decodeDelimitedFrame((await client)[0]).type).toBe("clientHello");
    const value = structuredClone(hello);
    const capabilities = [...value.capabilities];
    if (mode === "extra") capabilities.push({ name: "diagnostic", major: 1, minor: 0 });
    if (mode === "missing") capabilities.shift();
    const retire = mode === "retire" || mode === "unnegotiated retire";
    if (mode === "receipt" || retire)
      capabilities[3] = {
        name: "workspace.scoped-create",
        major: 1,
        minor: mode === "retire" ? 4 : 3,
      };
    if (mode === "legacy create")
      capabilities[3] = { name: "workspace.scoped-create", major: 1, minor: 0 };
    if (mode === "duplicate") capabilities[0] = capabilities[1]!;
    const frame = encodeDelimitedFrame({
      type: "agentHello",
      value: {
        ...value,
        capabilities,
        buildDigest: mode === "binary" ? "wrong" : runtime.buildDigest,
      },
    });
    socket.write(frame.subarray(0, 2));
    socket.write(frame.subarray(2));
    if (
      mode !== "valid" &&
      mode !== "generic request" &&
      mode !== "receipt" &&
      mode !== "unnegotiated receipt" &&
      !retire
    ) {
      await expect(handshake).rejects.toThrow(/refused/);
      return;
    }
    expect((await handshake).agentEpoch).toBe("epoch");
    if (mode === "receipt" || mode === "unnegotiated receipt" || retire) {
      const publicationId = retire ? `v2:${"a".repeat(64)}:${"b".repeat(64)}` : "a".repeat(64),
        version = "b".repeat(64);
      const request = {
        type: "scopedPublicationRequest",
        value: {
          requestId: "query",
          agentEpoch: "epoch",
          hostId: "host",
          accountId: "account",
          publicationId,
          version,
          canonicalRoot: "/root",
          rootIdentity: "1:2:3",
          leaf: "file",
          revision: 2,
          taskRevision: 7,
          size: 4,
          action: retire ? "retire" : "status",
          handle: "",
          bindingDigest: "",
          openRequestId: "",
        },
      } as const;
      expect(connection.supportsCapability("workspace.scoped-create", 3)).toBe(
        mode === "receipt" || retire,
      );
      if (mode === "unnegotiated receipt" || mode === "unnegotiated retire") {
        const received = vi.fn();
        socket.on("data", received);
        const failed = new Promise<void>((resolve) => connection!.onFailure(() => resolve()));
        await connection.send(request).catch(() => undefined);
        await failed;
        expect(received).not.toHaveBeenCalled();
        return;
      }
      const data = once(socket, "data");
      await connection.send(request);
      expect(decodeDelimitedFrame((await data)[0])).toEqual(request);
      const confirmation = connection.nextFrame();
      socket.write(
        encodeDelimitedFrame({
          type: "scopedPublicationResponse",
          value: {
            requestId: "query",
            publicationId,
            version,
            size: 4,
            status: retire ? "retired" : "confirmed",
          },
        }),
      );
      expect((await confirmation).type).toBe("scopedPublicationResponse");
      return;
    }
    if (mode === "generic request") {
      const received = vi.fn();
      socket.on("data", received);
      const failed = new Promise<void>((resolve) => connection!.onFailure(() => resolve()));
      await connection
        .send({
          type: "diagnosticRequest",
          value: {
            requestId: "req",
            operationId: "op",
            requestDigest: new Uint8Array(32),
            workspaceHandle: "",
            deadlineUnixMs: 1,
            kind: "ping",
          },
        })
        .catch(() => undefined);
      await failed;
      expect(received).not.toHaveBeenCalled();
    } else {
      const data = once(socket, "data");
      const header = {
        requestId: "req",
        agentEpoch: "epoch",
        hostIdentity: "host",
        accountIdentity: "account",
        scope: "file",
      };
      await connection.send({
        type: "scopedMetadataRequest",
        value: { ...header, path: "/fixture/file" },
      });
      expect(decodeDelimitedFrame((await data)[0]).type).toBe("scopedMetadataRequest");
      const reply = connection.nextFrame();
      socket.write(
        encodeDelimitedFrame({
          type: "scopedMetadataResponse",
          value: {
            ...header,
            platform: "linux",
            canonicalRoot: "/fixture",
            rootIdentity: "root",
            leaf: "file",
            leafIdentity: "entry",
            absent: false,
            errorCode: "",
          },
        }),
      );
      expect((await reply).type).toBe("scopedMetadataResponse");
      const released = once(socket, "data");
      await connection.send({
        type: "scopedCreateReleaseRequest",
        value: {
          requestId: "release",
          stageRequestId: "stage",
          handle: "",
          agentEpoch: "epoch",
          bindingDigest: "b".repeat(64),
          sha256: "a".repeat(64),
          revision: 1,
        },
      });
      expect(decodeDelimitedFrame((await released)[0]).type).toBe("scopedCreateReleaseRequest");
      const confirmation = connection.nextFrame();
      socket.write(
        encodeDelimitedFrame({
          type: "scopedCreateReleaseResponse",
          value: { requestId: "release", stageRequestId: "stage", released: true, errorCode: "" },
        }),
      );
      expect((await confirmation).type).toBe("scopedCreateReleaseResponse");
    }
  } finally {
    socket?.destroy();
    server.close();
    await connection?.closeConfirmed();
    await rm(dir, { recursive: true, force: true });
  }
});
