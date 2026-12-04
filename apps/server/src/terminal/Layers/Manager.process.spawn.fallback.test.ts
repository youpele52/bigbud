import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RemoteAgentConnectionError } from "../../remote-agent/remoteAgentConnection.ts";
import { SshOwnerClientOwnerError } from "../../ssh/sshOwnerClient.codec.wire.ts";
import { PtySpawnError, type PtyProcess, type PtySpawnInput } from "../Services/PTY.ts";
import { snapshot } from "./Manager.process-lifecycle.ts";
import { createTerminalSessionState } from "./Manager.session.state.ts";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import { trySpawnWith } from "./Manager.process.spawn.ts";

const preflight = vi.hoisted(() => ({
  composition: vi.fn(),
  resolveBinding: vi.fn(),
}));
vi.mock("../../remote-agent/remoteAgentDefault.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../remote-agent/remoteAgentDefault.ts")>()),
  getConfiguredRemoteAgentComposition: preflight.composition,
}));
vi.mock("../../remote-agent/remoteAgentAdmission.existing.ts", () => ({
  resolveExistingManagedRemoteAgentBinding: preflight.resolveBinding,
}));

const target =
  "ssh:host=fixture.example&user=dev&port=2222&auth=ssh-key&keyPath=%2Fkeys%2Ffixture&transport=agent";
const directTarget =
  "ssh:host=fixture.example&user=dev&port=2222&auth=ssh-key&keyPath=%2Fkeys%2Ffixture&transport=direct-ssh";
const binding = {
  runtime: { generation: "existing", version: "0.1.0" },
  expectedEpoch: "epoch-1",
  connectionId: "connection-1",
};

function makeSession() {
  return createTerminalSessionState({
    threadId: "thread-fallback",
    terminalId: "pane-fallback",
    executionTargetId: target,
    dropPathMode: "posix",
    cwd: "/workspace/repo",
    worktreePath: null,
    history: "",
    cols: 80,
    rows: 24,
    runtimeEnv: null,
  });
}

function makeContext(spawn: (input: PtySpawnInput) => Effect.Effect<PtyProcess, PtySpawnError>) {
  return {
    ptyAdapter: { spawn },
    directShellOwners: undefined,
  } as unknown as ProcessLifecycleContext;
}

const candidate = [{ shell: "/bin/sh", args: [], dropPathMode: "posix" as const }];

beforeEach(() => {
  preflight.composition.mockReset();
  preflight.resolveBinding.mockReset();
  preflight.resolveBinding.mockResolvedValue(binding);
});

describe("configured-agent terminal preflight fallback", () => {
  it("opens through Direct SSH after a proven agent-only preflight failure and reports fallback", async () => {
    const getBound = vi
      .fn()
      .mockRejectedValue(
        new RemoteAgentConnectionError(
          "Remote runtime protocol is incompatible.",
          "UNSUPPORTED_PROTOCOL_MAJOR",
        ),
      );
    preflight.composition.mockReturnValue({ managed: true, pool: { getBound } });
    const process = { pid: 44 } as PtyProcess;
    const spawn = vi.fn((_input: PtySpawnInput) => Effect.succeed(process));
    const session = makeSession();

    const result = await Effect.runPromise(
      trySpawnWith(makeContext(spawn), session, candidate, {}),
    );

    expect(preflight.resolveBinding).toHaveBeenCalledExactlyOnceWith(target);
    expect(getBound).toHaveBeenCalledExactlyOnceWith(target, binding, ["terminal.pty"]);
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      executionTargetId: directTarget,
      terminalTransportAttempt: {
        attemptedAgent: true,
        failureCategory: "agent-unavailable",
      },
    });
    expect(session.executionTargetId).toBe(target);
    expect(session.transportOutcome).toEqual({
      actualTransport: "direct-ssh",
      attemptedAgent: true,
      failureCategory: "agent-unavailable",
    });

    session.process = result.process;
    session.pid = result.process.pid;
    session.status = "running";
    expect(snapshot(session)).toMatchObject({
      executionTargetId: target,
      transportOutcome: {
        actualTransport: "direct-ssh",
        attemptedAgent: true,
        failureCategory: "agent-unavailable",
      },
    });
  });

  it("opens a Direct SSH shell when no agent runtime is configured", async () => {
    preflight.composition.mockReturnValue(null);
    const spawn = vi.fn((_input: PtySpawnInput) => Effect.succeed({ pid: 44 } as PtyProcess));
    const session = makeSession();
    await Effect.runPromise(trySpawnWith(makeContext(spawn), session, candidate, {}));
    expect(spawn.mock.calls[0]?.[0].executionTargetId).toBe(directTarget);
    expect(session.executionTargetId).toBe(target);
    expect(preflight.resolveBinding).not.toHaveBeenCalled();
  });

  it.each([
    ["authentication", new SshOwnerClientOwnerError("authRequired")],
    ["host key", new SshOwnerClientOwnerError("hostKeyChanged")],
    ["network", new SshOwnerClientOwnerError("targetUnreachableNoRoute")],
  ])("does not start a shell after an unsafe %s preflight error", async (_label, error) => {
    const getBound = vi.fn().mockRejectedValue(error);
    preflight.composition.mockReturnValue({ managed: true, pool: { getBound } });
    const spawn = vi.fn(
      (_input: PtySpawnInput) => Effect.succeed({ pid: 45 }) as Effect.Effect<PtyProcess>,
    );

    await expect(
      Effect.runPromise(trySpawnWith(makeContext(spawn), makeSession(), candidate, {})),
    ).rejects.toBeInstanceOf(PtySpawnError);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("does not switch transport or start a second shell after an agent spawn may have dispatched", async () => {
    preflight.composition.mockReturnValue({
      managed: true,
      pool: { getBound: vi.fn().mockResolvedValue({}) },
      ptyResolver: { restoreOrCreate: vi.fn() },
    });
    const spawn = vi.fn((_input: PtySpawnInput) =>
      Effect.fail(new PtySpawnError({ adapter: "test", message: "SSH connection timed out." })),
    );

    await expect(
      Effect.runPromise(
        trySpawnWith(
          makeContext(spawn),
          makeSession(),
          [...candidate, { shell: "/bin/bash", args: [], dropPathMode: "posix" as const }],
          {},
        ),
      ),
    ).rejects.toBeInstanceOf(PtySpawnError);
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0]?.[0].executionTargetId).toBe(target);
  });
});
