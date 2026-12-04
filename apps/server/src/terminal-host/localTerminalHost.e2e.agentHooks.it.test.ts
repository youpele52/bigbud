/**
 * Structured agent hooks on the real Rust local terminal host (`BIGBUD_TERMINAL_HOST_IT=1` and
 * `BIGBUD_TERMINAL_HOOK_TEST_BINARY`): the pane registers through the shared manager, the host
 * shell inherits the launch registration, and the native launcher's synthetic Claude child
 * produces live status and one completion per turn for that pane generation.
 */
import type { TerminalAgentStatus } from "@bigbud/contracts/workspace/terminal.activity.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { TerminalFinishedCandidate } from "../terminal/activity/terminalWorkSignalReader.ts";
import { TerminalHookControlOwner } from "../terminal/agentHooks/terminalHookControl.owner.ts";
import {
  hostE2eEnabled,
  makeHostE2eWorld,
  runEffect,
  until,
  type HostE2eWorld,
} from "./localTerminalHost.e2e.testUtils.ts";

const executable = process.env.BIGBUD_TERMINAL_HOOK_TEST_BINARY;
const worlds: HostE2eWorld[] = [];
const owners: TerminalHookControlOwner[] = [];
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.close();
  for (const world of worlds.splice(0)) await world.cleanup();
});

const EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "Notification",
  "PostToolUse",
  "Stop",
  "SessionEnd",
] as const;

async function writeProvider(dir: string, turn: string): Promise<string> {
  const script = join(dir, `fixture-${turn}.cjs`);
  await writeFile(
    script,
    `const settings = JSON.parse(process.argv[3]);
     for (const hook_event_name of ${JSON.stringify(EVENTS)}) {
       const command = settings.hooks[hook_event_name][0].hooks[0].command;
       const input = JSON.stringify({ hook_event_name, notification_type: 'permission_prompt',
         session_id: '44444444-4444-4444-8444-444444444444', prompt_id: ${JSON.stringify(turn)} });
       const result = require('node:child_process').spawnSync('/bin/sh', ['-c', command],
         { input, timeout: 1000 });
       if (result.status !== 0 || result.stdout.length) process.exit(3);
     }
     // A late legacy marker while the structured launch is still live.
     process.stdout.write('\\u001b]777;bigbud;done\\u0007');
     setTimeout(() => {}, 300);`,
  );
  const provider = join(dir, `claude-${turn}`);
  await writeFile(provider, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, {
    mode: 0o700,
  });
  return provider;
}

describe.skipIf(!hostE2eEnabled || !executable)("agent hooks on the Rust terminal host", () => {
  it("delivers live status and a completion per turn for the host pane", async () => {
    const w = await makeHostE2eWorld();
    worlds.push(w);
    const hooks = join(w.stateDir, "h");
    await mkdir(hooks, { mode: 0o700 });
    const completed: Array<{ terminalId: string; item: TerminalFinishedCandidate }> = [];
    const statuses: Array<TerminalAgentStatus | null> = [];
    const owner = await TerminalHookControlOwner.start({
      executable: executable!,
      socketPath: join(hooks, "c"),
      launchSocketPath: join(hooks, "l"),
      lookupTitle: async () => undefined,
      activity: {
        finished: (_thread, terminalId, item) =>
          Effect.sync(() => void completed.push({ terminalId, item })),
        agentStatus: (_thread, _pane, status) => Effect.sync(() => void statuses.push(status)),
      },
    });
    owners.push(owner);
    const legacy: TerminalFinishedCandidate[] = [];
    const backend = await w.backend({
      terminalHookLifecycle: owner,
      workSink: {
        submit: () => Effect.void,
        finished: (_thread, _pane, item) => Effect.sync(() => void legacy.push(item)),
      },
      shellIntegrationEnv: () => ({ BIGBUD_TERMINAL_AGENT_HOOKS: "1" }),
    });
    const pane = { threadId: "t", terminalId: "agent", cwd: w.cwd, cols: 80, rows: 24 };
    const snapshot = await runEffect(backend.manager.open(pane));

    for (const [index, turn] of ["turn-a", "turn-b"].entries()) {
      const provider = await writeProvider(w.cwd, turn);
      await runEffect(
        backend.manager.write({
          ...pane,
          data: `"$BIGBUD_TERMINAL_LAUNCHER_BINARY" --terminal-launch-claude '${provider}' x\r`,
        }),
      );
      await until(() => completed.length === index + 1, `completion ${index + 1}`, 15_000);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(legacy.filter((item) => item.source === "agent-hook")).toEqual([]);
    expect(completed.map(({ terminalId }) => terminalId)).toEqual(["agent", "agent"]);
    expect(completed.map(({ item }) => item.agentCompletion?.runtimeGeneration)).toEqual([
      snapshot.runtimeGeneration,
      snapshot.runtimeGeneration,
    ]);
    expect(new Set(completed.map(({ item }) => item.agentCompletion?.completionId)).size).toBe(2);
    const states = statuses.map((status) => status?.state ?? null);
    expect(states).toContain("needs-approval");
    expect(states.indexOf("needs-approval")).toBeLessThan(states.indexOf("finished"));
  }, 60_000);
});
