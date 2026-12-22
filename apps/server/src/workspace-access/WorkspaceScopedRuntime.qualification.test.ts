import { once } from "node:events";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { CodexAppServerManager } from "../codex/codexAppServerManager.ts";
import {
  startCodexAppServerProcess,
  startCodexAppServerProcessAsync,
} from "../codex/codexAppServerManager.process.ts";
import { resolveCodexOwnerRuntime } from "../codex/codexAppServerManager.process.remote.owner.ts";
import { makeProductionCodexSshOwner } from "../codex/codexAppServerManager.process.remote.production.ts";
import { thread } from "../orchestration/QueuedPromptPolicy.test.helpers.ts";
import { startIsolatedSession } from "../provider/Layers/Codex/Adapter.destination.ts";
import { scopedWorkspacePipes } from "../remote-agent/remoteAgentConnection.owner.production.scoped.ts";
import {
  decodeDelimitedFrame,
  encodeDelimitedFrame,
} from "../remote-agent/remoteAgentProtocol.codec.ts";
import {
  REMOTE_AGENT_PROTOCOL_MAJOR,
  REMOTE_AGENT_PROTOCOL_MINOR,
  REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES,
} from "../remote-agent/remoteAgentProtocol.ts";
import type { ProviderLeaseScope } from "../ssh/sshOwnerClient.codec.providerLease.ts";
import { isolatedStart } from "./WorkspaceTurnRuntime.ts";
import { runtime } from "./WorkspaceRemote.fixture.ts";

// A remote workspace on a qualified LOCAL provider is a separate capability.
// These tests concern the location of the Codex process itself. Never probe an
// installed binary, connect a real owner, or let a regression spawn a process.
const forbidden = vi.hoisted(() =>
  vi.fn((): never => {
    throw new Error("unqualified launch attempted");
  }),
);
vi.mock("../codex/codexAppServerManager.process.remote.ts", () => ({
  startRemoteCodexAppServerProcess: forbidden,
  startRemoteCodexAppServerProcessAsync: forbidden,
}));
vi.mock("../codex/codexAppServerManager.isolation.binary.ts", () => ({
  resolveIsolatedCodexBinary: forbidden,
}));
vi.mock("../codex/codexVersionCheck.ts", () => ({
  assertSupportedCodexCliVersion: forbidden,
  assertSupportedCodexCliVersionAsync: forbidden,
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: forbidden,
  spawnSync: forbidden,
  execFile: forbidden,
  execFileSync: forbidden,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  expect(forbidden).not.toHaveBeenCalled();
});

const current = thread({ session: null, runtimeMode: "approval-required" });
const endpoint = "http://127.0.0.1:4455/v1";
const direct = "ssh:host=remote.invalid&transport=direct-ssh";
const managed = "ssh:host=remote.invalid&transport=agent";
const input = {
  threadId: current.id,
  sessionEpoch: 7,
  cwd: "/fixture",
  binaryPath: "/fixture/native/codex",
  runtimeMode: "approval-required" as const,
};

it.each([direct, managed])(
  "denies an isolated provider on %s before selection, owner probe, or local fallback",
  async (target) => {
    vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", current.id);
    vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", endpoint);
    for (const location of [
      { providerRuntimeExecutionTargetId: target, workspaceExecutionTargetId: target },
      {
        providerRuntimeExecutionTargetId: target,
        workspaceExecutionTargetId: "local",
        executionTargetId: "local",
      },
      { executionTargetId: target },
    ]) {
      const failure = await Effect.runPromise(
        Effect.flip(isolatedStart({ ...current, ...location }, "codex", "approval-required")),
      );
      expect(failure.issue).toContain("No turn was sent");
      const attempted = { ...input, ...location, isolatedEndpoint: endpoint };
      expect(() => startCodexAppServerProcess(attempted, input.cwd)).toThrow(/fresh local/);
      await expect(startCodexAppServerProcessAsync(attempted, input.cwd)).rejects.toThrow(
        /fresh local/,
      );
    }
  },
);

it("does not turn a verified remote home or an isolated resume marker into a remote process grant", async () => {
  const manager = new CodexAppServerManager();
  const location = {
    providerRuntimeExecutionTargetId: managed,
    workspaceExecutionTargetId: managed,
    executionTargetId: managed,
  };
  const remoteHome = { executionTargetId: managed, cwd: input.cwd };
  for (const resumeCursor of [undefined, { isolatedCodex: true, threadId: "old-native" }]) {
    await expect(
      startIsolatedSession(manager, { ...input, ...location, resumeCursor }, input.binaryPath, {
        threadId: current.id,
        endpoint,
        remoteHome,
      }),
    ).rejects.toThrow(/no native fallback/);
  }
  expect(manager.listSessions()).toEqual([]);
});

// owner_provider_lease/launch.sh is Linux-only, discovers the provider (including
// npm launchers), and restores the account's login environment. Its version probe
// carries neither a pinned Codex digest nor an attestation of filesystem/process
// confinement, private state, or an isolated model channel. A matching CLI version
// and trusted SSH target cannot substitute for those missing guarantees.
it("distinguishes an ordinary SSH version probe and provider lease from isolated admission", async () => {
  const ordinary = resolveCodexOwnerRuntime({
    ...input,
    providerRuntimeExecutionTargetId: direct,
    workspaceExecutionTargetId: direct,
  });
  const scopes: ProviderLeaseScope[] = [];
  const owner = makeProductionCodexSshOwner(
    {
      async probeProvider(scope) {
        scopes.push(scope);
        return { code: 0, stdout: "codex-cli 0.177.4", stderr: "" };
      },
      async openProviderLease(_lease, scope) {
        scopes.push(scope);
        throw new Error("fixture refuses ordinary launch");
      },
      providerLeaseStatus: forbidden,
      closeProviderLease: forbidden,
    },
    direct,
  );
  await owner.probeProvider(ordinary, new AbortController().signal);
  const reservation = owner.startProvider({ ...ordinary, enableDefaultModeUserInput: false });
  await expect(reservation.ready).rejects.toThrow("fixture refuses ordinary launch");
  await reservation.cancel();
  const scope = {
    provider: "codex",
    threadId: current.id,
    sessionEpoch: input.sessionEpoch,
    cwd: input.cwd,
  };
  expect(scopes).toStrictEqual([scope, { ...scope, defaultModeUserInput: false }]);
  expect(() =>
    resolveCodexOwnerRuntime({
      ...input,
      providerRuntimeExecutionTargetId: managed,
      workspaceExecutionTargetId: managed,
    }),
  ).toThrow(/direct SSH/);
});

// The generic agent runner preserves HOME, PATH, XDG_CONFIG_HOME and SSH_AUTH_SOCK
// (process/runner.rs). The authenticated scoped-only channel must NOT accept its
// process frames, on either OS. This in-memory duplex has no listener or network.
it.each(["linux", "macos"])(
  "does not repurpose the %s scoped file channel to launch Codex",
  async (os) => {
    const sent: string[] = [];
    const wire = new Duplex({
      read() {},
      write(data, _encoding, done) {
        sent.push(decodeDelimitedFrame(data).type);
        done();
      },
    });
    const { stdin, stdout } = scopedWorkspacePipes(wire as Socket, {
      ...runtime,
      targetTriple: os === "linux" ? runtime.targetTriple : "aarch64-apple-darwin",
    });
    const protocol = {
      protocolMajor: REMOTE_AGENT_PROTOCOL_MAJOR,
      protocolMinor: REMOTE_AGENT_PROTOCOL_MINOR,
      maxFrameBytes: REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES,
    };
    try {
      stdin.write(
        encodeDelimitedFrame({
          type: "clientHello",
          value: {
            ...protocol,
            clientInstanceId: "test",
            connectionId: "conn",
            serverNonce: "nonce",
          },
        }),
      );
      const handshake = once(stdout, "data");
      wire.push(
        encodeDelimitedFrame({
          type: "agentHello",
          value: {
            ...protocol,
            agentVersion: runtime.version,
            buildDigest: runtime.buildDigest,
            os,
            architecture: os === "linux" ? "x86_64" : "aarch64",
            agentEpoch: "epoch",
            agentInstanceId: "scoped-1",
            maxJournalBytes: 0,
            maxOperationOutputBytes: 524288,
            capabilities: [
              "workspace.scoped-only",
              "workspace.scoped-read",
              "workspace.scoped-list",
              "workspace.scoped-create",
              "workspace.scoped-metadata",
            ].map((name) => ({
              name,
              major: 1,
              minor: name === "workspace.scoped-create" ? 4 : 0,
            })),
          },
        }),
      );
      expect(decodeDelimitedFrame((await handshake)[0]).type).toBe("agentHello");
      const refused = once(stdin, "error");
      stdin.write(
        encodeDelimitedFrame({
          type: "processRequest",
          value: {
            requestId: "test",
            operationId: "run",
            requestDigest: new Uint8Array(32),
            workspaceHandle: "none",
            command: input.binaryPath,
            args: ["app-server"],
            timeoutMs: 1000,
            maxOutputBytes: 4096,
          },
        }),
      );
      expect((await refused)[0]).toMatchObject({
        message: "Dedicated scoped workspace lease refused.",
      });
      expect(sent).toEqual(["clientHello"]);
    } finally {
      stdin.destroy();
      stdout.destroy();
      wire.destroy();
    }
  },
);
