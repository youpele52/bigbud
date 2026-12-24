import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { build } from "./remoteAgentAdmission.fixtures.ts";
import { emptyRemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { connectProductionTerminalHelper } from "./remoteAgentConnection.owner.production.terminal.ts";
import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import type { RemoteAgentHello } from "./remoteAgentProtocol.ts";

const selected = build(1, true);
const { runtime } = selected;
const target = { executionTargetId: "ssh:host=fixture&transport=direct-ssh", runtime };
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
  agentEpoch: "terminal-epoch",
  agentInstanceId: "instance",
  capabilities: [
    "terminal.workspace-bind",
    "terminal.pty",
    "terminal.pty-inventory",
    "terminal.pty-detach",
    "terminal.screen",
    "terminal.pty-input-reconcile",
  ].map((name) => ({ name, major: 1, minor: 0 })),
  maxFrameBytes: 1048576,
  maxOperationOutputBytes: 8 * 1024 * 1024,
  maxJournalBytes: 64 * 1024 * 1024,
};
function fixture(socketPath = "", stdout = JSON.stringify(registry)) {
  const openAgentControl = vi.fn(async (lease: Uint8Array) => ({
    lease,
    phase: "exited",
    kind: "readOnlyStatus",
    exitCode: 0,
    stderr: "",
    stdout,
  }));
  const openAgentProxyLease = vi.fn();
  const openScopedWorkspaceLease = vi.fn();
  const openTerminalHelperLease = vi.fn(async (lease: Uint8Array) => ({
    lease,
    phase: "listening",
    socketPath,
  }));
  const closeAgentProxyLease = vi.fn(async (lease: Uint8Array) => ({ lease, phase: "closed" }));
  const bound = {
    openAgentControl,
    openAgentProxyLease,
    openScopedWorkspaceLease,
    openTerminalHelperLease,
    closeAgentProxyLease,
    agentProxyLeaseStatus: async (lease: Uint8Array) => ({ lease, phase: "closed" }),
  };
  const descriptorFor = vi.fn(async () => ({
    kind: "alias",
    targetId: "fixture",
    user: "account",
  }));
  const capabilities = new Set(["terminal.helperLease"]);
  const ownerEpoch = Buffer.alloc(32, 1);
  const live = {
    descriptorFor,
    handle: { ownerEpoch, state: () => "open", capabilities, target: () => bound },
  } as unknown as SshOwnerProductionRegistration;
  return { deps: { owner: () => live }, descriptorFor, capabilities, ownerEpoch, ...bound };
}

it.each([
  "no-capability",
  "not-direct",
  "wrong-host",
  "changed-account",
  "absent",
  "removal",
  "quarantined",
  "not-signed",
  "deleted",
  "legacy",
  "other-build",
])("does not request a proxy with %s", async (reason) => {
  const state = structuredClone(registry);
  if (reason === "removal")
    Object.assign(state, { removal: { id: "fence", controllerId: "owner", startedAt: 1 } });
  if (reason === "quarantined") Object.assign(state.builds[0]!, { health: "quarantined" });
  if (reason === "not-signed") Object.assign(state.builds[0]!, { authenticated: false });
  if (reason === "deleted") Object.assign(state.builds[0]!, { binary: "absent" });
  const f = fixture("", reason === "absent" ? "absent" : JSON.stringify(state));
  if (reason === "no-capability") f.capabilities.clear();
  if (reason === "wrong-host")
    f.descriptorFor.mockResolvedValue({ kind: "alias", targetId: "other", user: "account" });
  if (reason === "changed-account")
    f.descriptorFor.mockResolvedValueOnce({ kind: "alias", targetId: "fixture", user: "other" });
  const requested =
    reason === "other-build"
      ? build(2, true).runtime
      : reason === "legacy"
        ? { ...runtime, origin: "legacy-external" as const }
        : runtime;
  const executionTargetId =
    reason === "not-direct" ? "ssh:host=fixture&transport=agent" : target.executionTargetId;
  await expect(
    connectProductionTerminalHelper({ executionTargetId, runtime: requested }, f.deps),
  ).rejects.toThrow();
  if (["no-capability", "not-direct", "wrong-host", "legacy"].includes(reason))
    expect(f.openAgentControl).not.toHaveBeenCalled();
  expect(f.openTerminalHelperLease).not.toHaveBeenCalled();
  expect(f.openAgentProxyLease).not.toHaveBeenCalled();
  expect(f.openScopedWorkspaceLease).not.toHaveBeenCalled();
});

it("cleans only the allocated lease on mismatched open receipts", async () => {
  const f = fixture("/not-used");
  f.openTerminalHelperLease.mockResolvedValueOnce({
    lease: Buffer.alloc(32),
    phase: "listening",
    socketPath: "/not-used",
  });
  await expect(connectProductionTerminalHelper(target, f.deps)).rejects.toThrow(/proxy session/);
  expect(f.closeAgentProxyLease).toHaveBeenCalledExactlyOnceWith(
    f.openTerminalHelperLease.mock.calls[0]![0],
  );
});

it.each([
  "valid",
  "setup",
  "enabled-pane",
  "recover-staged",
  "wrong-role",
  "wrong-build",
  "wrong-version",
  "wrong-os",
  "wrong-arch",
  "wrong-epoch",
  "missing-instance",
  "invalid-limits",
  "owner-replaced",
  "timeout",
])("validates the dedicated hello and isolates teardown: %s", async (reason) => {
  const dir = await mkdtemp(join(tmpdir(), "term-"));
  const path = process.platform === "win32" ? `\\\\.\\pipe\\term-${randomUUID()}` : join(dir, "s");
  const starts = reason === "setup" || reason === "enabled-pane";
  const staged = starts || reason === "recover-staged";
  const f = fixture(
    path,
    staged
      ? JSON.stringify({
          ...registry,
          current: null,
          builds: [{ ...selected, health: "staged", promotion: 0 }],
          stages: [
            {
              id: reason === "setup" ? `terminal-${runtime.sha256}` : "terminal-ready",
              phase: "published",
              buildId: selected.id,
            },
          ],
        })
      : undefined,
  );
  if (starts) f.capabilities.add("terminal.helperStart");
  const server = createServer();
  const sockets: Socket[] = [];
  const controller = new AbortController();
  server.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    socket.once("data", (data) => {
      expect(decodeDelimitedFrame(data).type).toBe("clientHello");
      if (reason === "timeout") {
        controller.abort();
        return;
      }
      if (reason === "owner-replaced") f.ownerEpoch.fill(2);
      const value = { ...hello };
      if (reason === "wrong-role")
        value.capabilities = [
          ...hello.capabilities,
          { name: "workspace.files", major: 1, minor: 0 },
        ];
      if (reason === "wrong-build") value.buildDigest = "wrong";
      if (reason === "wrong-version") value.agentVersion = "other";
      if (reason === "wrong-os") value.os = "macos";
      if (reason === "wrong-arch") value.architecture = "x86_64";
      if (reason === "missing-instance") value.agentInstanceId = "";
      if (reason === "invalid-limits") value.maxFrameBytes = 0;
      if (reason === "wrong-epoch") value.agentEpoch = "restarted";
      const frame = encodeDelimitedFrame({ type: "agentHello", value });
      socket.write(frame.subarray(0, 2));
      socket.write(frame.subarray(2));
    });
  });
  try {
    server.listen(path);
    await once(server, "listening");
    const connect = () =>
      connectProductionTerminalHelper(
        {
          executionTargetId: target.executionTargetId,
          ...(reason === "setup"
            ? { start: "setup" as const, runtime }
            : reason === "enabled-pane"
              ? { start: "enabled-pane" as const }
              : { expectedEpoch: hello.agentEpoch, runtime }),
          signal: controller.signal,
          timeoutMs: 3000,
        },
        f.deps,
      );
    if (reason === "valid" || staged) {
      const first = await connect();
      const second = await connect();
      expect(first.runtime).toEqual(runtime);
      expect(first.hello.agentEpoch).toBe(hello.agentEpoch);
      expect(first.connection).not.toBe(second.connection);
      const [leaseA, leaseB] = f.openTerminalHelperLease.mock.calls.map(([token]) => token);
      expect(leaseA).not.toEqual(leaseB);
      await first.connection.closeConfirmed();
      expect(f.closeAgentProxyLease).toHaveBeenCalledExactlyOnceWith(leaseA);
      await second.connection.closeConfirmed();
      expect(f.closeAgentProxyLease).toHaveBeenNthCalledWith(2, leaseB);
    } else {
      await expect(connect()).rejects.toThrow();
      expect(f.closeAgentProxyLease).toHaveBeenCalledExactlyOnceWith(
        f.openTerminalHelperLease.mock.calls[0]![0],
      );
    }
    expect(f.openAgentControl).toHaveBeenCalledWith(expect.any(Uint8Array), {
      kind: "readOnlyStatus",
    });
    if (starts)
      expect(f.openTerminalHelperLease).toHaveBeenCalledWith(expect.any(Uint8Array), runtime, true);
    else expect(f.openTerminalHelperLease).toHaveBeenCalledWith(expect.any(Uint8Array), runtime);
    expect(f.openAgentProxyLease).not.toHaveBeenCalled();
    expect(f.openScopedWorkspaceLease).not.toHaveBeenCalled();
  } finally {
    controller.abort();
    for (const socket of sockets) socket.destroy();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("aborts stalled descriptor discovery before it can dispatch late", async () => {
  const f = fixture();
  const waiting = Promise.withResolvers<{ kind: string; targetId: string; user: string }>();
  f.descriptorFor.mockReturnValueOnce(waiting.promise);
  await expect(
    connectProductionTerminalHelper({ ...target, timeoutMs: 25 }, f.deps),
  ).rejects.toThrow(/timed out/);
  waiting.resolve({ kind: "alias", targetId: "fixture", user: "account" });
  await waiting.promise;
  expect(f.openAgentControl).not.toHaveBeenCalled();
  expect(f.openTerminalHelperLease).not.toHaveBeenCalled();
});

it("retires an uncertain helper open once without retrying another recipe", async () => {
  const f = fixture();
  f.openTerminalHelperLease.mockRejectedValueOnce(new Error("owner interrupted"));
  await expect(connectProductionTerminalHelper(target, f.deps)).rejects.toThrow(/interrupted/);
  expect(f.openTerminalHelperLease).toHaveBeenCalledTimes(1);
  expect(f.closeAgentProxyLease).toHaveBeenCalledExactlyOnceWith(
    f.openTerminalHelperLease.mock.calls[0]![0],
  );
  expect(f.openAgentProxyLease).not.toHaveBeenCalled();
});
