import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it, vi } from "vitest";
import type { SshOwnerClientProductionProviderClient } from "../../../ssh/sshOwnerClient.client.productionProvider.ts";
import { runExclusiveProviderProbe } from "../../../ssh/sshOwnerProductionProviderGate.ts";
import { prepareRemoteOhMyPi } from "./Remote.ts";
import { spawnOhMyPi } from "./RpcProcess.ts";

const input = {
  executionTargetId: "ssh:example",
  threadId: "thread",
  sessionEpoch: 9,
  cwd: "/srv/work",
  access: "write",
};
const directory = `/home/u/.bigbud-omp/${createHash("sha256").update(input.threadId).digest("hex")}`;
const sessionFile = `${directory}/existing.jsonl`;
const version = { code: 0, stdout: `omp/19.8.9\n${directory}\n`, stderr: "" };

it("opens the exact probed OMP scope, negotiates RPC v2 over owner sockets and cancels pending work", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "omp-"));
  const sockets = new Set<Socket>();
  const stdioSocketPath = join(tmp, "io");
  const stderrSocketPath = join(tmp, "err");
  const io = createServer((socket) => {
    sockets.add(socket);
    socket.write(
      JSON.stringify({
        type: "ready",
        protocolVersion: 1,
        supportedProtocolVersions: [1, 2],
        maxFrameBytes: 1024,
        maxReassembledFrameBytes: 4096,
      }) + "\n",
    );
    createInterface({ input: socket }).on("line", (line) => {
      const { id, type } = JSON.parse(line);
      if (type === "hold") return;
      socket.write(
        JSON.stringify({
          type: "response",
          id,
          command: type,
          success: true,
          data: type === "negotiate_protocol" ? { protocolVersion: 2 } : { sessionFile },
        }) + "\n",
      );
    });
  });
  const err = createServer((socket) => {
    sockets.add(socket);
    socket.end();
  });
  try {
    await Promise.all([
      new Promise<void>((resolve) => io.listen(stdioSocketPath, resolve)),
      new Promise<void>((resolve) => err.listen(stderrSocketPath, resolve)),
    ]);
    const client: SshOwnerClientProductionProviderClient = {
      probeProvider: vi.fn(async () => version),
      openProviderLease: vi.fn(async (lease: Uint8Array) => ({
        phase: "listening" as const,
        lease,
        stdioSocketPath,
        stderrSocketPath,
      })),
      providerLeaseStatus: async (lease) => ({ phase: "closed", lease }),
      closeProviderLease: vi.fn(async (lease: Uint8Array) => ({ phase: "closed" as const, lease })),
    };
    const bind = vi.fn(async () => client);
    const prepared = await prepareRemoteOhMyPi({ ...input, sessionFile }, bind);
    expect(bind).toHaveBeenCalledWith(input.executionTargetId);
    expect(prepared.directory).toBe(directory);
    const scope = {
      provider: "ohMyPi",
      cwd: input.cwd,
      threadId: input.threadId,
      sessionEpoch: 9,
      ompApproval: "write",
      sessionFile,
    };
    expect(client.probeProvider).toHaveBeenCalledWith(scope);
    const controller = new AbortController();
    const onExit = vi.fn();
    const rpc = await spawnOhMyPi({
      remote: prepared.remote,
      cwd: input.cwd,
      binaryPath: "/never/run/local",
      env: { LOCAL_ONLY: "1" },
      args: ["--bad"],
      signal: controller.signal,
      onFrame: vi.fn(),
      onExit,
    });
    expect(client.openProviderLease).toHaveBeenCalledWith(expect.any(Uint8Array), scope);
    await expect(rpc.request({ type: "get_state" })).resolves.toEqual({ sessionFile });
    const pending = rpc.request({ type: "hold" });
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
    rpc.close();
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
    expect(client.closeProviderLease).toHaveBeenCalledTimes(1);
    // Recovery must probe the replacement owner, not reuse the previous lease.
    const replacement = { ...client, probeProvider: vi.fn(async () => version) };
    const resumed = await prepareRemoteOhMyPi(
      { ...input, sessionEpoch: 10, sessionFile },
      async () => replacement,
    );
    expect(replacement.probeProvider).toHaveBeenCalledWith({ ...scope, sessionEpoch: 10 });
    const second = await spawnOhMyPi({
      remote: resumed.remote,
      cwd: input.cwd,
      binaryPath: "/never/run/local",
      args: [],
      onFrame: vi.fn(),
      onExit,
    });
    await expect(second.request({ type: "get_state" })).resolves.toEqual({ sessionFile });
    second.close();
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(2));
    expect(client.closeProviderLease).toHaveBeenCalledTimes(2);
  } finally {
    for (const socket of sockets) socket.destroy();
    io.close();
    err.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

it("refuses unbound targets, foreign transcripts and unsafe access without local fallback", async () => {
  const none = vi.fn(async () => undefined);
  await expect(prepareRemoteOhMyPi({ ...input, access: "--invalid" }, none)).rejects.toThrow(
    "scope",
  );
  expect(none).not.toHaveBeenCalled();
  await expect(prepareRemoteOhMyPi(input, none)).rejects.toThrow("No SSH owner");
  const client: SshOwnerClientProductionProviderClient = {
    probeProvider: async () => version,
    openProviderLease: vi.fn(),
    providerLeaseStatus: vi.fn(),
    closeProviderLease: vi.fn(),
  };
  await expect(
    prepareRemoteOhMyPi({ ...input, sessionFile: "/other/file" }, async () => client),
  ).rejects.toThrow("transcript");
  expect(client.openProviderLease).not.toHaveBeenCalled();
  await expect(runExclusiveProviderProbe(input.executionTargetId, async () => true)).resolves.toBe(
    true,
  );
});
