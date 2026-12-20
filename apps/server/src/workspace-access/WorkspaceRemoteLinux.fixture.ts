import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { expect, vi } from "vitest";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { RemoteAgentConnectionPool } from "../remote-agent/remoteAgentConnectionPool.ts";
import * as startup from "../remote-agent/remoteAgentInstalledStartup.state.ts";
import * as selection from "../remote-agent/remoteAgentControl.selection.ts";
import * as status from "../remote-agent/remoteAgentReadOnlyStatus.ts";
import * as ssh from "../remote-agent/remoteAgentConnection.owner.production.ts";
import { scopedWorkspacePipes } from "../remote-agent/remoteAgentConnection.owner.production.scoped.ts";
import { parseRemoteAgentCheckOutput } from "../remote-agent/remoteAgentIdentity.ts";
import { remoteAgentBuildId } from "../remote-agent/remoteAgentRuntime.ts";
import { emptyRemoteAgentRegistry } from "../remote-agent/remoteAgentInstall.registry.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import * as trusted from "../ssh/sshTrustedTargets.ts";
import { target } from "./WorkspaceRemote.fixture.ts";

// Same scratch image contract as WorkspaceLinuxOwners.integration.test.ts. No pulls,
// host mounts, network, real SSH descriptors, credentials or supervisor processes.
const image = process.env.BIGBUD_TEST_SCOPED_LINUX_IMAGES?.split(",")[0];
const docker = process.env.BIGBUD_TEST_LOCAL_DOCKER;
export const linuxFixtureAvailable =
  !!image && !!docker && process.platform === "darwin" && process.arch === "arm64";

export function linuxTransport() {
  if (!docker || !image || !/^sha256:[0-9a-f]{64}$/u.test(image))
    throw new Error("local fixture image required");
  const args = [
    "--host",
    "unix:///var/run/docker.sock",
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=65534:65534",
    "--tmpfs",
    "/scratch:rw,noexec,nosuid,nodev,uid=65534,gid=65534,mode=0700,size=4m",
    "-i",
    image,
    "/agent",
  ];
  const check = parseRemoteAgentCheckOutput(
    execFileSync(docker, [...args, "--check"], { encoding: "utf8", timeout: 10000 }),
  );
  const sha256 = process.env.BIGBUD_TEST_SCOPED_LINUX_SHA256 ?? "a".repeat(64);
  const runtime = {
    generation: "gen-1",
    origin: "managed" as const,
    version: check.version,
    sha256,
    buildDigest: check.buildDigest,
    targetTriple: `${check.architecture}-unknown-linux-musl`,
    binaryPath: `/root/bin/${check.version}/${sha256}/bigbud-remote-agent`,
    statePath: "/root/runtimes/gen-1",
    socketPath: "/root/runtimes/gen-1/supervisor.sock",
    logPath: "/root/runtimes/gen-1/supervisor.log",
  };
  const id = remoteAgentBuildId(runtime);
  const epoch = "fixture-epoch";
  const connectionId = "fixture-connection";
  const binding = { runtime, expectedEpoch: epoch, connectionId };
  const create = vi.fn(
    async () =>
      ({
        handshake: async () => ({
          agentVersion: check.version,
          buildDigest: check.buildDigest,
          os: check.operatingSystem,
          architecture: check.architecture,
          protocolMajor: check.protocolMajor,
          protocolMinor: check.protocolMinor,
          agentEpoch: epoch,
          agentInstanceId: "supervisor",
          maxFrameBytes: 1048576,
          maxJournalBytes: 1048576,
          maxOperationOutputBytes: 1048576,
          capabilities: [],
        }),
        supportsCapability: () => false,
        request: () => {
          throw new Error("unscoped supervisor route");
        },
        close: () => {},
        onFailure: () => () => {},
      }) as unknown as RemoteAgentConnection,
  );
  const pool = new RemoteAgentConnectionPool({ create, resolveBinding: async () => binding });
  const installed = vi
    .spyOn(startup, "installedRemoteAgentStartup")
    .mockImplementation((id) =>
      id === target
        ? ({ managed: true, pool } as NonNullable<
            ReturnType<typeof startup.installedRemoteAgentStartup>
          >)
        : null,
    );
  const trust = vi.spyOn(trusted, "trustedSshTargetIds").mockResolvedValue([target]);
  const registration = {
    handle: {
      state: () => "open",
      ownerEpoch: new Uint8Array(32).fill(1),
      capabilities: new Set(["workspace.scopedLease"]),
    },
  } as unknown as SshOwnerProductionRegistration;
  const selected = vi
    .spyOn(selection, "remoteAgentOwnerSelection")
    .mockReturnValue({ owner: () => registration });
  const registry = vi.spyOn(status, "readRemoteAgentRegistryReadOnly").mockResolvedValue({
    ...emptyRemoteAgentRegistry(),
    current: id,
    currentConnectionId: connectionId,
    builds: [
      { id, runtime, health: "healthy", promotion: 1, binary: "present", authenticated: true },
    ],
    pins: [{ owner: `connection:${connectionId}`, buildId: id }],
    launches: [{ id: runtime.generation, buildId: id, phase: "ready", epoch }],
    admissions: [{ id: connectionId, buildId: id, phase: "ready", epoch }],
  });
  const exits: Promise<unknown>[] = [];
  const opened = vi.spyOn(ssh, "makeProductionScopedWorkspaceOwner").mockImplementation(() => ({
    async openAgentProxy(input, signal) {
      signal?.throwIfAborted();
      expect(input).toEqual({ executionTargetId: target, runtime });
      const process = spawn(docker, [...args, "--scoped-workspace"], { stdio: "pipe" });
      const io = Duplex.from({ writable: process.stdin, readable: process.stdout });
      const exit = once(process, "close").then(([code, signal]) => ({
        code: code as number | null,
        signal: signal as string | null,
      }));
      exits.push(exit);
      return {
        pipes: { ...scopedWorkspacePipes(io as Socket, runtime), stderr: process.stderr },
        exit,
        close: async () => {
          process.stdin.end();
          await exit;
        },
      };
    },
  }));
  return {
    binding,
    pool,
    opened,
    create,
    registry,
    async close() {
      pool.closeAll();
      opened.mockRestore();
      registry.mockRestore();
      selected.mockRestore();
      trust.mockRestore();
      installed.mockRestore();
      await Promise.all(exits);
    },
  };
}
