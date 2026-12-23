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

const piFixture = `
  if (process.argv[2] !== '--extension' || process.argv[4] !== '--continue' || process.env.BIGBUD_TERMINAL_LAUNCH_TOKEN) process.exit(2);
  const handlers = {};
  (await import(process.argv[3])).default({ on: (name, handler) => { handlers[name] = handler; } });
  const ctx = {mode: 'tui'};
  handlers.agent_start({}, {mode:'rpc'});
  handlers.session_start({}, ctx);
  handlers.agent_start({}, ctx);
  handlers.session_shutdown({reason:'reload'}, ctx);
  handlers.session_start({}, ctx);
  for (const outcome of ['aborted', 'error', undefined, 'unknown', 'completed']) {
    handlers.agent_start({}, ctx);
    handlers.agent_before_settle({outcome: 'completed'});
    handlers.agent_start({}, ctx);
    if (outcome === 'completed') {
      const prompt = {reason: 'ui_prompt', kind: 'confirm', title: 'private'};
      handlers.ui_prompt_start(prompt);
      handlers.ui_prompt_start(prompt);
      handlers.ui_prompt_end(prompt);
      handlers.ui_prompt_end(prompt);
    }
    if (outcome) handlers.agent_before_settle({outcome});
    handlers.agent_settled({aborted:outcome === 'aborted'});
    handlers.agent_settled({aborted:false});
  }
  handlers.session_shutdown({reason:'quit'}, ctx);
`;

const ompFixture = `
  if (process.argv[2] !== '--extension' || process.argv[4] !== '--continue' || process.env.BIGBUD_TERMINAL_LAUNCH_TOKEN) process.exit(2);
  const handlers = {};
  (await import(process.argv[3])).default({ on: (name, handler) => { handlers[name] = handler; } });
  let resolve;
  const formDialog = () => new Promise((done) => { resolve = done; });
  const ui = { formDialog };
  const ctx = { hasUI: true, ui: Object.create(ui), resolveToolApproval() { process.exit(4); } };
  handlers.session_start({}, ctx);
  handlers.agent_start({}, ctx);
  const stale = ui.formDialog('private');
  handlers.session_shutdown({type:'session_shutdown'}, ctx);
  if (ui.formDialog !== formDialog) process.exit(8);
  handlers.session_start({}, ctx);
  for (const stopReason of ['aborted', 'error', 'stop']) {
    handlers.agent_start({}, ctx);
    if (stopReason === 'aborted') {
      await Promise.resolve();
      resolve(undefined);
      await stale;
    }
    if (stopReason === 'stop') {
      const abort = new AbortController();
      const request = { approvalId: 'one', answerable: false, signal: abort.signal };
      if (handlers.tool_approval_requested(request, ctx) !== undefined) process.exit(5);
      handlers.tool_approval_requested(request, ctx);
      handlers.tool_approval_resolved({ approvalId: 'other', approved: true });
      abort.abort();
      handlers.tool_approval_requested({ approvalId: 'two' }, ctx);
      handlers.tool_approval_resolved({ approvalId: 'two', approved: false });
      const first = ui.formDialog('private');
      await Promise.resolve();
      const answer = { data: { private: 'answer' } };
      resolve(answer);
      if (await first !== answer) process.exit(6);
      const cancel = new AbortController();
      const second = ui.formDialog('private', {signal: cancel.signal});
      await Promise.resolve();
      cancel.abort();
      resolve(undefined);
      await second;
    }
    handlers.agent_end({ willContinue: true, messages: [{ role: 'assistant', stopReason: 'stop' }] });
    handlers.agent_start();
    handlers.agent_end({ messages: [{ role: 'assistant', stopReason }] });
    handlers.agent_end({ messages: [{ role: 'assistant', stopReason: 'stop' }] });
  }
  handlers.session_shutdown();
  if (ui.formDialog !== formDialog) process.exit(7);
`;

it.skipIf(process.platform === "win32" || !executable || !scratch).each([
  [false, "claude"],
  [true, "claude"],
  [false, "omp"],
  [true, "omp"],
  [false, "pi"],
  [true, "pi"],
] as const)(
  "delivers consecutive child completions with nativeLaunchListener=%s for %s",
  async (nativeLaunchListener, name) => {
    if (!executable || !scratch) return;
    const dir = await mkdtemp(join(scratch, "lh-"));
    try {
      const provider = join(dir, name);
      const fixture = `
        if(process.argv[2] !== '--settings' || process.env.BIGBUD_TERMINAL_LAUNCH_TOKEN || !process.env.BIGBUD_TERMINAL_HOOK_TOKEN) process.exit(2);
        const settings = JSON.parse(process.argv[3]);
        for (const hook_event_name of ['SessionStart','UserPromptSubmit','Stop','SessionEnd']) {
          const command = settings.hooks[hook_event_name][0].hooks[0].command;
          const result = require('node:child_process').spawnSync('/bin/sh',['-c',command],{input: JSON.stringify({hook_event_name,session_id:'33333333-3333-4333-8333-333333333333',prompt_id:'turn'}),timeout:1000});
          if (result.status !== 0 || result.stdout.length || result.stderr.length) process.exit(3);
        }
      `;
      const script = join(dir, name !== "claude" ? "fixture.mjs" : "fixture.cjs");
      await writeFile(script, { pi: piFixture, omp: ompFixture, claude: fixture }[name]);
      await writeFile(provider, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, {
        mode: 0o700,
      });
      const states: string[] = [];
      const completed: TerminalFinishedCandidate[] = [];
      const lookup = vi.fn(async () => ({ customTitle: "Fixture native title" }));
      const owner = await TerminalHookControlOwner.start({
        executable,
        nativeLaunchListener,
        lookupTitle: createTerminalHookClaudeTitleLookup(lookup),
        socketPath: join(dir, "c"),
        launchSocketPath: join(dir, "l"),
        activity: {
          agentStatus: (_thread, _pane, status) =>
            Effect.sync(() => void states.push(status?.state ?? "clear")),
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
          const child = spawn(
            executable,
            [`--terminal-launch-${name}`, provider, name !== "claude" ? "--continue" : "synthetic"],
            {
              cwd: dir,
              env: {
                BIGBUD_TERMINAL_LAUNCH_SOCKET: shell.socketPath,
                BIGBUD_TERMINAL_LAUNCH_TOKEN: shell.token,
              },
              stdio: "ignore",
            },
          );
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
        if (name !== "claude") {
          expect(states.filter((state) => state === "error")).toHaveLength(2);
          expect(
            states.filter((state, index) => state === "idle" && states[index - 1] === "working"),
          ).toHaveLength(name === "pi" ? 8 : 4);
        }
        if (name === "pi") {
          expect(states.filter((state) => state.startsWith("needs-"))).toEqual([
            "needs-input",
            "needs-input",
          ]);
          expect(lookup).not.toHaveBeenCalled();
        } else if (name === "omp") {
          const waits = [
            "needs-approval",
            "working",
            "needs-approval",
            "working",
            "needs-input",
            "working",
            "needs-input",
            "working",
          ];
          expect(states.filter((state) => state.startsWith("needs-"))).toHaveLength(8);
          const transitions = states.flatMap((state, index) =>
            state.startsWith("needs-") ? [state, states[index + 1]] : [],
          );
          expect(transitions).toEqual([...waits, ...waits]);
          expect(lookup).not.toHaveBeenCalled();
        } else {
          expect(completed.map((item) => item.agentCompletion?.title)).toEqual([
            "Fixture native title",
            "Fixture native title",
          ]);
          expect(lookup).toHaveBeenCalledTimes(2);
          expect(lookup).toHaveBeenCalledWith("33333333-3333-4333-8333-333333333333", { dir });
        }
        await shell.close();
      } finally {
        await owner.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
