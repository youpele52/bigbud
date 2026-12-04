import { createTerminalHookClaudeTitleLookup } from "./terminalHookClaudeTitle.ts";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { TerminalHookControlOwner } from "./terminalHookControl.owner.ts";

const executable = process.env.BIGBUD_TERMINAL_HOOK_TEST_BINARY;
const scratch = process.env.BIGBUD_TERMINAL_HOOK_TEST_SCRATCH;

it.skipIf(process.platform === "win32" || !executable || !scratch).each([false, true])(
  "delivers consecutive child completions with nativeLaunchListener=%s",
  async (nativeLaunchListener) => {
    if (!executable || !scratch) return;
    const dir = await mkdtemp(join(scratch, "lh-"));
    try {
      const provider = join(dir, "claude");
      const fixture = `
        if(process.argv[2] !== '--settings' || process.env.BIGBUD_TERMINAL_LAUNCH_TOKEN || !process.env.BIGBUD_TERMINAL_HOOK_TOKEN) process.exit(2);
        const settings = JSON.parse(process.argv[3]);
        for (const hook_event_name of ['SessionStart','UserPromptSubmit','Stop','SessionEnd']) {
          const command = settings.hooks[hook_event_name][0].hooks[0].command;
          const result = require('node:child_process').spawnSync('/bin/sh',['-c',command],{input: JSON.stringify({hook_event_name,session_id:'33333333-3333-4333-8333-333333333333',prompt_id:'turn'}),timeout:1000});
          if (result.status !== 0 || result.stdout.length || result.stderr.length) process.exit(3);
        }
      `;
      const script = join(dir, "fixture.cjs");
      await writeFile(script, fixture);
      await writeFile(provider, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, {
        mode: 0o700,
      });
      const completed: TerminalFinishedCandidate[] = [];
      const lookup = vi.fn(async () => ({ customTitle: "Fixture native title" }));
      const owner = await TerminalHookControlOwner.start({
        executable,
        nativeLaunchListener,
        lookupTitle: createTerminalHookClaudeTitleLookup(lookup),
        socketPath: join(dir, "c"),
        launchSocketPath: join(dir, "l"),
        activity: {
          finished: (_thread, _pane, item) => Effect.sync(() => void completed.push(item)),
        },
      });
      try {
        const shell = await owner.registerShell({
          cwd: dir,
          threadId: "fixture-thread",
          terminalId: "fixture-pane",
          runtimeGeneration: "birth",
          isCurrent: () => true,
        });
        for (const count of [1, 2]) {
          const child = spawn(executable, ["--terminal-launch-claude", provider, "synthetic"], {
            cwd: dir,
            env: {
              BIGBUD_TERMINAL_LAUNCH_SOCKET: shell.socketPath,
              BIGBUD_TERMINAL_LAUNCH_TOKEN: shell.token,
            },
            stdio: "ignore",
          });
          const exit = await new Promise<number | null>((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", resolve);
          });
          expect(exit).toBe(0);
          await vi.waitFor(() => expect(completed).toHaveLength(count));
        }
        expect(completed.map((item) => item.agentCompletion?.runtimeGeneration)).toEqual([
          "birth",
          "birth",
        ]);
        expect(new Set(completed.map((item) => item.agentCompletion?.completionId)).size).toBe(2);
        expect(completed.map((item) => item.agentCompletion?.title)).toEqual([
          "Fixture native title",
          "Fixture native title",
        ]);
        expect(lookup).toHaveBeenCalledTimes(2);
        expect(lookup).toHaveBeenCalledWith("33333333-3333-4333-8333-333333333333", { dir });
        await shell.close();
      } finally {
        await owner.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
