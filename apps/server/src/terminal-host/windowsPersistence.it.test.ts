/** Real Windows only. Never accept node-pty fallback as persistence evidence. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import type { PtyProcess } from "../terminal/Services/PTY.ts";
import { makeLocalTerminalHostPtyAdapter } from "./localTerminalHost.adapter.ts";
import {
  makeTerminalHostOwnerStore,
  realLocalTerminalHostController,
  recordPty,
} from "./localTerminalHost.parity.testUtils.ts";
import { localTerminalHostPaths } from "./localTerminalHost.paths.ts";
import { makeLocalTerminalHostProcesses } from "./localTerminalHost.process.ts";
import { makeLocalTerminalHostRegistry } from "./localTerminalHost.registry.ts";

it.runIf(process.platform === "win32" && process.env.BIGBUD_TERMINAL_HOST_IT === "1")(
  "reattaches the same ConPTY after client and database restart, then confirms job exit",
  async () => {
    const stateDir = await realpath(await mkdtemp(join(tmpdir(), "bb-win-host-")));
    const paths = localTerminalHostPaths(stateDir);
    const processes = makeLocalTerminalHostProcesses();
    const registry = makeLocalTerminalHostRegistry(paths);
    const shell = join(process.env.SystemRoot!, "System32", "cmd.exe");
    const input = {
      shell,
      env: { SystemRoot: process.env.SystemRoot, ComSpec: shell, TERM: "xterm-256color" },
      cwd: stateDir,
      ownerKey: JSON.stringify(["test-thread", "pane"]),
      executionTargetId: "local",
      cols: 96,
      rows: 24,
    };
    const key = `terminal:${input.ownerKey}`;
    const client = async () => {
      const db = await makeTerminalHostOwnerStore(stateDir);
      const controller = realLocalTerminalHostController(paths, processes);
      const host = makeLocalTerminalHostPtyAdapter({
        controller,
        stateDir,
        owners: db.store,
        fallback: { spawn: () => Effect.die(new Error("Unexpected in-process shell")) },
      });
      return {
        db,
        host,
        close: async () => {
          host.close();
          await db.dispose();
        },
      };
    };
    let backend = await client();
    let pane: PtyProcess | undefined;
    try {
      pane = await Effect.runPromise(backend.host.adapter.spawn(input));
      const first = recordPty(pane);
      const pid = pane.pid;
      expect(pid).toBeGreaterThan(0);
      pane.write("set BB_PROOF=survived\r");
      pane.write("echo before-%BB_PROOF%\r");
      await first.waitFor("before-survived");
      await vi.waitFor(
        async () => expect((await backend.db.store.get(key))?.inputAcknowledged).toBe(2),
        { timeout: 10000 },
      );
      const original = await backend.db.store.get(key);
      expect(original?.resourceId).toBe(pane.remoteResourceId);
      first.dispose();
      await pane.detachRemote!();
      pane = undefined;
      await backend.close();
      backend = await client();
      pane = await Effect.runPromise(
        backend.host.adapter.spawn({
          ...input,
          recoverOnly: true,
          expectedRemoteResourceId: original!.resourceId,
        }),
      );
      expect(pane.recovered).toBe(true);
      expect(pane.pid).toBe(pid);
      expect(pane.remoteResourceId).toBe(original!.resourceId);
      expect((await backend.db.store.get(key))?.epoch).toBe(original!.epoch);
      const second = recordPty(pane);
      pane.resize(104, 32);
      pane.write("echo after-%BB_PROOF%\r");
      await second.waitFor("after-survived");
      second.dispose();
      await pane.prepareRestart!();
      expect((await backend.db.store.get(key))?.state).toBe("terminal");
      pane = undefined;
    } finally {
      await pane?.prepareRestart?.().catch(() => undefined);
      pane?.detach?.();
      await backend.close();
      // Do not kill by a stale PID or remove a live generation. Wait for idle self-exit.
      for (const row of await registry.read())
        if (row.pid) expect(await processes.waitForExit(row.pid, 80000)).toBe(true);
      await rm(stateDir, { recursive: true, force: true });
    }
  },
  180000,
);
