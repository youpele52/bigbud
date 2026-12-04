import { spawn } from "node:child_process";
import { Effect } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { terminalHookProviderLaunch } from "./terminalHookProviderLaunch.ts";
import { TerminalHookControlClient } from "./terminalHookControl.client.ts";
import { TerminalHookCompletionDispatcher } from "./terminalHookControl.dispatch.ts";

const executable = process.env.BIGBUD_TERMINAL_HOOK_TEST_BINARY;
const scratch = process.env.BIGBUD_TERMINAL_HOOK_TEST_SCRATCH;

function submit(socket: string, token: string): Promise<number | undefined> {
  const frame = Buffer.alloc(26);
  frame.writeUInt8(1, 0);
  frame.writeUInt8(4, 1);
  frame.writeBigUInt64BE(5n, 2);
  frame.writeBigUInt64BE(1n, 10);
  return new Promise((resolve, reject) => {
    const connection = createConnection({ path: socket });
    connection.setTimeout(1_000, () => connection.destroy(new Error("fixture deadline")));
    connection.once("connect", () =>
      connection.end(Buffer.concat([Buffer.from(token, "hex"), frame])),
    );
    connection.once("data", (chunk: Buffer) => {
      resolve(chunk[0]);
      connection.destroy();
    });
    connection.once("error", reject);
    connection.once("close", () => reject(new Error("fixture did not receive a reply")));
  });
}

it.skipIf(process.platform === "win32" || !executable || !scratch)(
  "bridges a real companion completion into terminal activity without replay",
  async () => {
    if (!executable || !scratch) return;
    const dir = await mkdtemp(join(scratch, "h-"));
    const socket = join(dir, "s");
    try {
      const client = await TerminalHookControlClient.start(executable, socket);
      try {
        const completed: TerminalFinishedCandidate[] = [];
        const dispatcher = new TerminalHookCompletionDispatcher({
          finished: (_thread, _pane, completion) =>
            Effect.sync(() => void completed.push(completion)),
        });
        const lease = dispatcher.bind({
          pane: "3",
          launch: "5",
          runtimeGeneration: "gen",
          threadId: "thread",
          terminalId: "pane",
          isCurrent: () => true,
        });
        const registration = await client.registerLaunch("3", "5", true, {
          provider: "claude",
          executable: "/bin/claude",
          args: ["--resume", "fixture"],
        });
        const token = registration.capability;
        expect(registration.hookEnvironment).toMatchObject({
          BIGBUD_TERMINAL_HOOK_TOKEN: token,
          BIGBUD_TERMINAL_HOOK_PANE: "3",
          BIGBUD_TERMINAL_HOOK_LAUNCH: "5",
        });
        expect(registration.hookEnvironment.BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET).toBeTruthy();
        expect(registration.launchArgs?.[0]).toBe("--settings");
        expect(JSON.parse(registration.launchArgs?.[1] ?? "{}")).toMatchObject({
          hooks: { Stop: expect.any(Array) },
        });
        expect(registration.launchArgs?.slice(2)).toEqual(["--resume", "fixture"]);
        expect(await submit(socket, token)).toBe(1);
        const update = await client.poll();
        expect(update).not.toBeNull();
        if (!update) return;
        expect(await lease.dispatch(update)).toBe(true);
        expect(await lease.dispatch(update)).toBe(false);
        expect(await client.poll()).toBeNull();
        expect(await client.snapshot("3")).toEqual({
          launch: "5",
          snapshot: { revision: "1", status: "finished" },
        });
        expect(completed.map((entry) => entry.agentCompletion)).toEqual([
          { runtimeGeneration: "gen", completionId: "5:1", proof: "turn" },
        ]);
      } finally {
        client.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32" || !executable || !scratch)(
  "hands the exact child scoped settings and completes a synthetic Claude turn",
  async () => {
    if (!executable || !scratch) return;
    const dir = await mkdtemp(join(scratch, "h-"));
    try {
      const client = await TerminalHookControlClient.start(executable, join(dir, "s"));
      try {
        const fixture = `
          const settings = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1]);
          const fs = require('node:fs');
          const payload = 'fixture-hook-input.json';
          for (const hook_event_name of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
            const command = settings.hooks[hook_event_name][0].hooks[0].command;
            fs.writeFileSync(payload, JSON.stringify({hook_event_name,session_id:'fixture',prompt_id:'turn'}));
            const fd = fs.openSync(payload, 'r');
            const child = require('node:child_process').spawnSync('/bin/sh', ['-c', command], {
              stdio:[fd,'pipe','pipe'],timeout:1000,
            });
            fs.closeSync(fd);
            if (child.status !== 0 || child.stdout.length || child.stderr.length) process.exit(2);
          }
        `;
        const args = ["-e", fixture, "--"];
        const registration = await client.registerLaunch("9", "10", false, {
          provider: "claude",
          executable: process.execPath,
          args,
        });
        const launch = terminalHookProviderLaunch(
          process.execPath,
          args,
          process.env,
          registration,
        );
        expect(launch).toBeDefined();
        if (!launch) return;
        // Node hosts the synthetic CLI, so its evaluation flags precede the provider argv.
        await new Promise<void>((resolve, reject) => {
          const child = spawn(launch.executable, [...args, ...launch.args.slice(0, 2)], {
            cwd: dir,
            env: launch.env,
            stdio: "ignore",
          });
          child.once("error", reject);
          child.once("exit", (code) =>
            code === 0 ? resolve() : reject(new Error(`Synthetic CLI exited ${code}`)),
          );
        });
        expect((await client.poll())?.snapshot.status).toBe("idle");
        expect((await client.poll())?.snapshot.status).toBe("working");
        expect((await client.poll())?.completedTurn).toBe("1");
        expect(await client.poll()).toBeNull();
      } finally {
        client.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
