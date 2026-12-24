import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import { RemoteAgentPtyClient } from "../remote-agent/remoteAgentPtyClient.create.ts";
import { RemoteAgentWorkspaceClient } from "../remote-agent/remoteAgentWorkspaceClient.ts";
import {
  connectTerminalHelper,
  terminalHelperEnv,
  terminalHelperHandle,
  verifyTerminalHelper,
} from "./terminalHelper.adapter.ts";

const binary = process.env.BIGBUD_TERMINAL_HELPER_BINARY;
const wait = { timeout: 5000 };
const denied = { code: "UNEXPECTED_MESSAGE" };

async function checkRestricted(connection: RemoteAgentConnection, home: string, ptyId: string) {
  const workspaceHandle = terminalHelperHandle(home);
  const workspace = new RemoteAgentWorkspaceClient(connection);
  const operation = () => ({
    operationId: randomUUID(),
    requestId: randomUUID(),
    workspaceHandle,
    requestDigest: new Uint8Array(32),
  });
  const rejectFrame = async (frame: RemoteAgentFrame) => {
    await expect(
      connection.request(frame, () => true, AbortSignal.timeout(3000)),
    ).rejects.toMatchObject(denied);
  };
  await expect(workspace.readFile({ ...operation(), path: "seed" })).rejects.toMatchObject(denied);
  await rejectFrame({
    type: "writeFileRequest",
    value: {
      ...operation(),
      path: "forbidden",
      expectedSha256: "",
      createOnly: false,
      bytes: Buffer.from("bad"),
    },
  });
  await expect(
    workspace.searchFilenames({ ...operation(), path: "", query: "seed", maxResults: 10 }),
  ).rejects.toMatchObject(denied);
  await rejectFrame({
    type: "processRequest",
    value: {
      ...operation(),
      command: "/usr/bin/touch",
      args: [join(home, "ran")],
      timeoutMs: 1000,
      maxOutputBytes: 1024,
    },
  });
  await rejectFrame({
    type: "ptyCloseAllRequest",
    value: { requestId: randomUUID(), reason: "quit", managedOnly: true },
  });
  const client = new RemoteAgentPtyClient(connection);
  const create = {
    workspaceHandle,
    cwd: "",
    shell: "/bin/sh",
    args: ["-i"],
    cols: 80,
    rows: 24,
    requestDigest: new Uint8Array(32),
    lifecycle: { lifecycleManaged: true },
  };
  for (const overrides of [
    { lifecycle: { lifecycleManaged: true, evictPtyId: ptyId } },
    { lifecycle: { lifecycleManaged: true, localLaunch: true } },
    { lifecycle: {} },
    { ptyId: "" },
    { requestDigest: new Uint8Array(31) },
  ]) {
    await expect(client.create({ ...create, ...overrides })).rejects.toMatchObject(denied);
  }
  expect(existsSync(join(home, "forbidden"))).toBe(false);
  expect(existsSync(join(home, "ran"))).toBe(false);
}

it.runIf(Boolean(binary) && process.platform !== "win32").each(["detach", "proxy loss"] as const)(
  "retains only the verified managed shell across disposable proxies after %s",
  async (disconnect) => {
    if (!binary) throw new Error("Missing terminal helper binary");
    const binaryPath = await realpath(binary);
    // Short canonical Unix paths keep sockaddr_un within its platform limit.
    const home = await realpath(await mkdtemp("/tmp/bb-th-"));
    const socket = join(home, ".bigbud-terminal", "terminal.sock");
    const server = spawn(binaryPath, ["--terminal-server"], {
      env: terminalHelperEnv(home),
      cwd: home,
      detached: true,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exited = once(server, "close");
    try {
      await vi.waitFor(async () => expect((await stat(socket)).isSocket()).toBe(true), wait);
      expect((await stat(home)).mode & 0o077).toBe(0);
      const other = join(home, "other");
      await mkdir(other);
      await writeFile(join(home, "seed"), "seed");
      const probe = RemoteAgentConnection.local({
        binaryPath,
        args: ["--terminal-proxy"],
        env: terminalHelperEnv(home),
      });
      // Send a real create but deliberately do not consume its reply. A separate
      // connection must recover the original PID without starting a second shell.
      const recovery = await connectTerminalHelper(binaryPath, home, undefined, other);
      try {
        const lost = RemoteAgentConnection.local({
          binaryPath,
          args: ["--terminal-proxy"],
          env: terminalHelperEnv(home),
        });
        const reservation = {
          epoch: recovery.epoch,
          workspaceHandle: recovery.workspaceHandle,
          ptyId: randomUUID(),
          digest: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
        };
        try {
          verifyTerminalHelper(await lost.handshake(), recovery.epoch);
          await lost.send({
            type: "ptyCreateRequest",
            value: {
              requestId: randomUUID(),
              ptyId: reservation.ptyId,
              workspaceHandle: reservation.workspaceHandle,
              requestDigest: Buffer.from(reservation.digest, "hex"),
              cwd: "",
              shell: "/bin/sh",
              args: ["-i"],
              cols: 80,
              rows: 24,
              lifecycleManaged: true,
            },
          });
          await vi.waitFor(
            async () =>
              expect(
                (await recovery.inventory()).some((entry) => entry.ptyId === reservation.ptyId),
              ).toBe(true),
            wait,
          );
        } finally {
          await lost.closeConfirmed();
        }
        const receipt = await recovery.reconcileCreate(reservation);
        const recovered = await recovery.attach(receipt, {
          output: 0,
          allocated: 0,
          acknowledged: 0,
        });
        expect(recovered.pid).toBe(receipt.pid);
        let output = "";
        recovered.onData((text) => {
          output += text;
        });
        recovered.write("printf 'recovered-%s\\n' \"$$\"\r");
        await vi.waitFor(() => expect(output).toContain(`recovered-${receipt.pid}`), wait);
        await recovered.close(true);
        await expect(
          recovery.create(async () => {
            throw new Error("reservation unavailable");
          }),
        ).rejects.toThrow("reservation unavailable");
        expect(
          (await recovery.inventory()).filter((entry) => entry.state === "running"),
        ).toHaveLength(0);
      } finally {
        await recovery.close();
      }
      const cursor = { allocated: 0, acknowledged: 0, output: 0 };
      const receipt = await (async () => {
        try {
          const epoch = verifyTerminalHelper(await probe.handshake());
          const workspace = new RemoteAgentWorkspaceClient(probe);
          const handle = terminalHelperHandle(home);
          const rejectBinding = () =>
            expect(workspace.openWorkspace(handle, other)).rejects.toMatchObject({
              code: "INVALID_TERMINAL_ROOT",
            });
          await rejectBinding();
          await workspace.openWorkspace(handle, home);
          const first = await connectTerminalHelper(binaryPath, home, epoch);
          try {
            const { pty, receipt } = await first.create();
            pty.setDurability({
              async allocated(sequence) {
                cursor.allocated = sequence;
              },
              async acknowledged(sequence) {
                cursor.acknowledged = sequence;
              },
              async output(sequence) {
                cursor.output = sequence;
              },
            });
            let output = "";
            pty.onData((text) => {
              output += text;
            });
            pty.write("saved=retained; printf 'ready-%s\\n' \"$saved\"\r");
            await vi.waitFor(() => {
              expect(output).toContain("ready-retained");
              expect(cursor.acknowledged).toBe(1);
            }, wait);
            await rejectBinding();
            await checkRestricted(probe, home, pty.ptyId);
            // In the loss case the proxy disappears without a PTY detach request.
            if (disconnect === "detach") await pty.detachRemote();
            return receipt;
          } finally {
            await first.close();
          }
        } finally {
          await probe.closeConfirmed();
        }
      })();
      await expect(connectTerminalHelper(binaryPath, home, "wrong-epoch")).rejects.toThrow(/epoch/);
      const second = await connectTerminalHelper(binaryPath, home, receipt.epoch);
      try {
        await expect(second.attach({ ...receipt, ptyId: randomUUID() }, cursor)).rejects.toThrow(
          /receipt/,
        );
        await expect(
          second.attach({ ...receipt, digest: "00".repeat(32) }, cursor),
        ).rejects.toThrow(/receipt/);
        await expect(second.attach(receipt, { ...cursor, allocated: 2 })).rejects.toThrow(
          /Unconfirmed/,
        );
        const resumed = await second.attach(receipt, cursor);
        expect(resumed.pid).toBe(receipt.pid);
        const screen = await resumed.screenSnapshot({ attachRenderer: false });
        expect(screen.modelState).toBe("live");
        expect(screen.fidelity).toBe("full");
        expect(Buffer.from(screen.ansi).toString("utf8")).toContain("ready-retained");
        let live = "";
        resumed.onData((text) => {
          live += text;
        });
        resumed.write("printf 'live-%s\\n' \"$saved\"\r");
        await vi.waitFor(() => expect(live).toContain("live-retained"), wait);
        await resumed.close(true);
        await vi.waitFor(
          async () =>
            expect(
              (await second.inventory()).filter((entry) => entry.state === "running"),
            ).toHaveLength(0),
          wait,
        );
      } finally {
        await second.close();
      }
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 2000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
        await rm(home, { recursive: true, force: true });
      }
    }
  },
);
