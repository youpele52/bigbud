import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it, vi } from "vitest";
import { canonicalizeRemoteAgentArtifact } from "../remote-agent/remoteAgentArtifact.ts";
import {
  artifact,
  bytes,
  installManagerFixture,
  paths,
} from "../remote-agent/remoteAgentInstallManager.fixtures.ts";
import { makeRemoteAgentInstaller } from "../remote-agent/remoteAgentServerLayer.installer.ts";
import type { RemoteAgentInstallSource } from "../remote-agent/remoteAgentInstallManager.ts";
import type { RemoteAgentControl } from "../remote-agent/remoteAgentControl.ts";
import { setupTerminalHelper } from "./terminalHelper.setup.ts";

const ops = vi.hoisted(() => ({ dependencies: vi.fn() }));
vi.mock("../remote-agent/remoteAgentControl.owner.install.ts", async (load) => ({
  ...(await load<object>()),
  makeOwnerRemoteAgentInstallDependencies: ops.dependencies,
}));
const id = "ssh:host=fixture&transport=direct-ssh";
function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signed = {
    ...artifact,
    signature: {
      ...artifact.signature,
      value: sign(
        null,
        Buffer.from(canonicalizeRemoteAgentArtifact(artifact)),
        privateKey,
      ).toString("base64"),
    },
  };
  const source: RemoteAgentInstallSource = {
    manifest: { schemaVersion: 1, artifacts: [signed] },
    trustStore: { test: publicKey.export({ type: "spki", format: "pem" }).toString() },
  };
  const loadInstallSource = vi.fn(async () => source);
  const download = vi.fn(async () => bytes);
  const { manager, control: base } = installManagerFixture({ readArtifactBytes: download });
  const control: RemoteAgentControl = {
    ...base,
    inventory: async () => ({
      entries: [],
      uniqueDigests: new Set<string>(),
      partialCandidate: false,
      unknownOwner: false,
      untracked: false,
      uncertain: false,
      noncompliant: false,
    }),
  };
  const upload = vi.fn(async () => paths);
  const adopt = vi.fn(async () => paths);
  const placed = vi.fn(async () => "absent");
  const verify = vi.fn(async () => undefined);
  ops.dependencies.mockReturnValue({
    probePlatform: async () => ({
      operatingSystem: "linux",
      architecture: "aarch64",
      targetTriple: artifact.targetTriple,
    }),
    openControl: async () => control,
    probePlacedArtifact: placed,
    installArtifact: upload,
    adoptPlacedArtifact: adopt,
    verifyInstalledAgent: verify,
  });
  const installer = makeRemoteAgentInstaller({
    installManager: manager,
    loadInstallSource,
    pool: { close: vi.fn() },
  });
  const capabilities = new Set(["terminal.helperStart", "terminal.helperLease"]);
  const descriptorFor = vi.fn(async () => ({
    kind: "alias",
    targetId: "fixture",
    user: "account",
  }));
  const generation = Buffer.alloc(32, 2);
  const live = {
    handle: {
      target: () => ({ generation }),
      ownerEpoch: Buffer.alloc(32, 1),
      state: () => "open",
      capabilities,
    },
    descriptorFor,
  };
  const closeConfirmed = vi.fn(async () => undefined);
  const hello = {
    agentEpoch: "new",
    capabilities: [
      "terminal.workspace-bind",
      "terminal.pty",
      "terminal.pty-inventory",
      "terminal.pty-detach",
      "terminal.screen",
      "terminal.pty-input-reconcile",
    ].map((name) => ({ name, major: 1, minor: 0 })),
  };
  const connect = vi.fn(async () => ({ hello, connection: { closeConfirmed } }));
  const controller = new AbortController();
  const run = () =>
    setupTerminalHelper(id, installer, controller.signal, {
      select: () => ({ owner: () => live as never }),
      control: async () => control,
      connect: connect as never,
    });
  return {
    run,
    generation,
    controller,
    loadInstallSource,
    descriptorFor,
    capabilities,
    upload,
    adopt,
    placed,
    verify,
    download,
    control,
    connect,
    closeConfirmed,
    hello,
    source,
  };
}

it("stages signed bytes without selecting a full agent, verifies the live role and reuses installed bytes", async () => {
  const f = fixture();
  await f.run();
  expect(f.upload).toHaveBeenCalledOnce();
  expect(f.verify).toHaveBeenCalledOnce();
  expect(f.connect).toHaveBeenCalledWith(
    expect.objectContaining({
      executionTargetId: id,
      start: "setup",
      runtime: expect.objectContaining({ sha256: artifact.sha256 }),
    }),
    expect.anything(),
  );
  expect(f.closeConfirmed).toHaveBeenCalledOnce();
  f.placed.mockResolvedValue("managed");
  await f.run();
  expect(f.adopt).toHaveBeenCalledOnce();
  expect(f.download).toHaveBeenCalledOnce();
  const registry = await f.control.registry.read();
  expect(registry.current).toBeNull();
  expect(registry.pending).toBeNull();
  expect(registry.launches).toHaveLength(0);
  expect(registry.updates).toHaveLength(0);
  expect(registry.stages.filter((s) => s.id === "terminal-ready")).toHaveLength(1);
  expect(registry.builds[0]).toMatchObject({
    health: "staged",
    authenticated: true,
    binary: "present",
  });
});
it.each([
  "missing-capability",
  "changed-account",
  "reconnected",
  "untrusted",
  "invalid-signature",
  "aborted",
  "bad-hello",
  "wrong-bytes",
  "failed-check",
])("does not publish readiness: %s", async (reason) => {
  const f = fixture();
  if (reason === "missing-capability") f.capabilities.delete("terminal.helperStart");
  if (reason === "changed-account")
    f.descriptorFor.mockResolvedValueOnce({ kind: "alias", targetId: "fixture", user: "other" });
  if (reason === "reconnected")
    f.verify.mockImplementationOnce(async () => {
      f.generation.fill(3);
    });
  if (reason === "untrusted")
    f.loadInstallSource.mockResolvedValue({ ...f.source, allowUntrustedDevelopmentArtifact: true });
  if (reason === "invalid-signature")
    f.loadInstallSource.mockResolvedValue({ ...f.source, trustStore: {} });
  if (reason === "aborted") f.controller.abort();
  if (reason === "bad-hello") f.hello.capabilities.pop();
  if (reason === "wrong-bytes") f.download.mockResolvedValue(new Uint8Array([0]));
  if (reason === "failed-check") f.verify.mockRejectedValue(new Error("failed check"));
  await expect(f.run()).rejects.toThrow();
  expect((await f.control.registry.read()).stages.some((s) => s.id === "terminal-ready")).toBe(
    false,
  );
  if (reason !== "bad-hello") expect(f.connect).not.toHaveBeenCalled();
  else expect(f.closeConfirmed).toHaveBeenCalledOnce();
  if (!["bad-hello", "failed-check", "reconnected"].includes(reason))
    expect(f.upload).not.toHaveBeenCalled();
});
it("rejects concurrent setup for one target without a second upload", async () => {
  const f = fixture();
  const first = f.run();
  await expect(f.run()).rejects.toThrow(/already running/);
  await first;
  expect(f.upload).toHaveBeenCalledOnce();
});
