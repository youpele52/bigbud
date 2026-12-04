import { describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  spawnMock.mockImplementation(() => {
    throw new Error("no legacy SSH spawn is allowed for an owner provider service");
  });
  return { ...actual, spawn: spawnMock };
});

import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { makeSshOwnerPiClient } from "./sshOwnerClient.client.pi.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";

const targetId = "ssh:host=fixture&auth=ssh-key&transport=direct-ssh";
const binary = "/opt/bigbud/pi";
const workspace = "/tmp/bigbud-provider-workspace";
const threadId = ThreadId.makeUnsafe("thread-provider-service");
const lease = new Uint8Array(32).fill(7);

function duplexRecorder() {
  const operations: unknown[] = [];
  const takeChannels = () => ({
    pipes: {
      stdin: { end: vi.fn(), destroy: vi.fn(), on: vi.fn(), write: vi.fn() } as never,
      stdout: { destroy: vi.fn(), on: vi.fn(), pipe: vi.fn() } as never,
      stderr: { destroy: vi.fn(), on: vi.fn() } as never,
    },
    dispose: vi.fn(),
  });
  const execute = vi.fn(async (operation: unknown) => {
    operations.push(operation);
    return { lease, pid: 1, closed: true };
  });
  return { takeChannels, execute: execute as never, operations };
}

describe("selected provider service grants", () => {
  it("starts Pi through the configured remote executable with the resume path", async () => {
    const recorder = duplexRecorder();
    const owner = makeSshOwnerPiClient(
      targetId,
      undefined,
      binary,
      recorder.takeChannels as never,
      recorder.execute,
      async () => ({ status: 0, stdout: "pi v0.99.0\n", stderr: "" }),
    );
    const runtime = {
      provider: "pi" as const,
      threadId,
      sessionEpoch: 3,
      executionTargetId: targetId,
      binaryPath: binary,
      cwd: workspace,
      sessionFile: `${workspace}/.pi/session.jsonl`,
    };
    expect(await owner.probeProvider(runtime, new AbortController().signal)).toBe("pi v0.99.0\n");
    owner.startProvider(runtime);
    await vi.waitFor(() => expect(recorder.operations).toHaveLength(1));
    expect(recorder.operations[0]).toMatchObject({
      kind: "openSshOwnerPi",
      threadId,
      sessionEpoch: 3,
      cwd: workspace,
      binaryPath: binary,
      sessionFile: `${workspace}/.pi/session.jsonl`,
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("refuses a different target and a different executable", async () => {
    const recorder = duplexRecorder();
    const owner = makeSshOwnerPiClient(
      targetId,
      undefined,
      binary,
      recorder.takeChannels as never,
      recorder.execute,
      async () => ({ status: 0, stdout: "1.2.3", stderr: "" }),
    );
    const runtime = {
      provider: "pi" as const,
      threadId,
      sessionEpoch: 3,
      executionTargetId: "ssh:host=other&transport=direct-ssh",
      binaryPath: binary,
      cwd: workspace,
    };
    await expect(owner.probeProvider(runtime, new AbortController().signal)).rejects.toBeInstanceOf(
      SshOwnerClientOwnerError,
    );
    await expect(
      owner.probeProvider(
        { ...runtime, executionTargetId: targetId, binaryPath: "/usr/bin/env" },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SshOwnerClientOwnerError);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("keeps the proof binding refusing a resume operand without a product service", () => {
    const recorder = duplexRecorder();
    const owner = makeSshOwnerPiClient(
      targetId,
      undefined,
      undefined,
      recorder.takeChannels as never,
      recorder.execute,
      async () => ({ status: 0, stdout: "1.2.3", stderr: "" }),
    );
    expect(() =>
      owner.startProvider({
        provider: "pi",
        threadId,
        sessionEpoch: 3,
        executionTargetId: targetId,
        binaryPath: binary,
        cwd: workspace,
        sessionFile: `${workspace}/.pi/session.jsonl`,
      }),
    ).toThrow(SshOwnerClientOwnerError);
  });
});
