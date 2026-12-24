import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import { build, fixture } from "../remote-agent/remoteAgentAdmission.fixtures.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentOwnerStore } from "../remote-agent/remoteAgentOwners.ts";
import { PtySpawnError, type PtyProcess, type PtySpawnInput } from "../terminal/Services/PTY.ts";
import { makeTerminalHostOwnerStore } from "./localTerminalHost.parity.testUtils.ts";
import { terminalHelperEnv, verifyTerminalHelper } from "./terminalHelper.adapter.ts";
import { isHelperOwner } from "./terminalHelper.identity.ts";
import { routeTerminalHelper, withHelperLifecycle } from "./terminalHelper.route.ts";

const binary = process.env.BIGBUD_TERMINAL_HELPER_BINARY;
const target = "ssh:host=fixture&transport=direct-ssh";
const wait = { timeout: 5000 };
const key = (pane: string) => `terminal:${JSON.stringify(["thread", pane])}`;

async function owner(store: RemoteAgentOwnerStore, pane: string) {
  const row = await store.get(key(pane));
  if (!row) throw new Error("Missing durable terminal owner");
  return row;
}

// Neither input echo nor restored screen history can supply the expanded PID and shell variable.
async function probe(
  pty: PtyProcess,
  store: RemoteAgentOwnerStore,
  pane: string,
  sequence: number,
) {
  let output = "";
  const off = pty.onData((text) => {
    output += text;
  });
  try {
    const save = sequence === 1 ? `marker=${pane}; ` : "";
    pty.write(`${save}printf 'proof-%s-%s-%s\\n' "$$" "$marker" ${sequence}\r`);
    await vi.waitFor(async () => {
      expect(output).toContain(`proof-${pty.pid}-${pane}-${sequence}`);
      const row = await owner(store, pane);
      expect(row.inputAcknowledged).toBe(sequence);
      expect(row.nextInputSequence).toBe(sequence + 1);
      expect(row.outputSequence).toBeGreaterThan(0);
    }, wait);
  } finally {
    off();
  }
}

it.runIf(Boolean(binary) && process.platform !== "win32")(
  "routes through verified real proxies, retains the SQLite owner after opt-out and closes only its exact PTY",
  async () => {
    if (!binary) throw new Error("Missing terminal helper binary");
    const binaryPath = await realpath(binary);
    const home = await realpath(await mkdtemp("/tmp/bb-route-"));
    const env = terminalHelperEnv(home);
    const server = spawn(binaryPath, ["--terminal-server"], {
      cwd: home,
      env,
      detached: true,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exited = once(server, "close");
    const connections = new Set<RemoteAgentConnection>();
    const observers = new Set<PtyProcess>();
    let db: Awaited<ReturnType<typeof makeTerminalHostOwnerStore>> | undefined;
    try {
      await vi.waitFor(
        async () =>
          expect((await stat(join(home, ".bigbud-terminal", "terminal.sock"))).isSocket()).toBe(
            true,
          ),
        wait,
      );
      db = await makeTerminalHostOwnerStore(home);
      const store = db.store;
      const { control } = fixture();
      const selected = build(2, true);
      let enabled = true;
      let available = true;
      const native = vi.fn(() =>
        Effect.fail(
          new PtySpawnError({ adapter: "native", message: "Unexpected native fallback" }),
        ),
      );
      const status = vi.fn(async () => "unknown" as const);
      const close = vi.fn(async () => {
        throw new Error("Unexpected native close");
      });
      const options: Parameters<typeof routeTerminalHelper>[0] = {
        enabled: (id) => enabled && id === target,
        owners: () => store,
        control: async (id) => {
          expect(id).toBe(target);
          return control;
        },
        open: async (input) => {
          expect(input.executionTargetId).toBe(target);
          if (!available) throw new Error("Missing terminal helper");
          if (input.runtime) expect(input.runtime).toEqual(selected.runtime);
          const connection = RemoteAgentConnection.local({
            binaryPath,
            args: ["--terminal-proxy"],
            env,
          });
          connections.add(connection);
          const hello = await connection.handshake();
          verifyTerminalHelper(hello, input.expectedEpoch);
          return { connection, hello, runtime: selected.runtime };
        },
      };
      const route = routeTerminalHelper(options, native);
      const lifecycle = withHelperLifecycle(options, { status, close });
      const input = (pane: string): PtySpawnInput => ({
        ownerKey: JSON.stringify(["thread", pane]),
        executionTargetId: target,
        shell: "/bin/sh",
        env: { TERM: "xterm-256color" },
        cwd: home,
        remoteCwd: home,
        cols: 80,
        rows: 24,
      });
      const launch = async (pane: string, recoverOnly = false) => {
        const process = await Effect.runPromise(route({ ...input(pane), recoverOnly }));
        observers.add(process);
        return process;
      };
      available = false;
      await expect(launch("missing")).rejects.toThrow(/persistent terminal/i);
      expect(await store.get(key("missing"))).toBeUndefined();
      available = true;
      const cancel = new AbortController();
      const aborted = routeTerminalHelper(
        {
          ...options,
          control: async () => {
            const active = Array.from(connections).at(-1)!;
            const request = vi.spyOn(active, "request");
            cancel.abort();
            expect(request).not.toHaveBeenCalled();
            return control;
          },
        },
        native,
      );
      await expect(
        Effect.runPromise(aborted({ ...input("cancelled"), recoverySignal: cancel.signal })),
      ).rejects.toThrow(/persistent terminal/i);
      expect((await store.get(key("cancelled")))?.state).not.toBe("may-have-been-sent");
      expect((await control.registry.read()).pins).toHaveLength(0);
      const first = await launch("first");
      const peer = await launch("peer");
      await probe(first, store, "first", 1);
      await probe(peer, store, "peer", 1);
      const before = await owner(store, "first");
      const other = await owner(store, "peer");
      expect(before.state).toBe("may-have-been-sent");
      expect(isHelperOwner(before)).toBe(true);
      expect(before.resourceId).toBe(first.remoteResourceId);
      expect(before.helperPid).toBe(first.pid);
      await expect(
        store.update(before.ownerKey, (row) => ({ ...row, helperPid: first.pid + 1 })),
      ).rejects.toThrow();
      expect(await lifecycle.status({ ...before, helperPid: first.pid + 1 })).toBe("unknown");
      expect(before.reservationId).toBeTruthy();
      expect(before.terminalCwd).toBe(home);
      const pins = async () => (await control.registry.read()).pins;
      const pin = { buildId: selected.id, owner: `${before.ownerKey}:${before.resourceId}` };
      const peerPin = { buildId: selected.id, owner: `${other.ownerKey}:${other.resourceId}` };
      expect(await pins()).toEqual(expect.arrayContaining([pin, peerPin]));
      await first.detachRemote!();
      observers.delete(first);
      enabled = false;
      available = false;
      await expect(launch("first", true)).rejects.toThrow(/persistent terminal/i);
      expect((await owner(store, "first")).resourceId).toBe(before.resourceId);
      expect(await lifecycle.status(before)).toBe("unknown");
      available = true;
      const resumed = await launch("first", true);
      expect(resumed.pid).toBe(first.pid);
      expect(resumed.recovered).toBe(true);
      expect(resumed.remoteResourceId).toBe(before.resourceId);
      expect((await owner(store, "first")).reservationId).toBe(before.reservationId);
      await probe(resumed, store, "first", 2);
      await resumed.detachRemote!();
      observers.delete(resumed);
      expect(await lifecycle.status(before)).toBe("live");
      await lifecycle.close(before);
      expect((await owner(store, "first")).state).toBe("terminal");
      expect(await pins()).not.toContainEqual(pin);
      expect(await pins()).toContainEqual(peerPin);
      await probe(peer, store, "peer", 2);
      await peer.detachRemote!();
      observers.delete(peer);
      await lifecycle.close(other);
      expect(await pins()).not.toContainEqual(peerPin);
      expect(native).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    } finally {
      for (const observer of observers) observer.detach?.();
      await Promise.allSettled(
        Array.from(connections, (connection) => connection.closeConfirmed()),
      );
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 2000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
        await db?.dispose();
        await rm(home, { recursive: true, force: true });
      }
    }
  },
  30000,
);
