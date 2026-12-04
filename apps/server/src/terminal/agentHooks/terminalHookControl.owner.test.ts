import { assert, it } from "@effect/vitest";
import { rejects } from "node:assert/strict";
import { Effect } from "effect";
import type { TerminalFinishedCandidate } from "../activity/terminalWorkSignalReader.ts";
import { TerminalHookControlOwner } from "./terminalHookControl.owner.ts";
import type { TerminalHookControlChild } from "./terminalHookControl.protocol.ts";

class FakeProviderChild implements TerminalHookControlChild {
  private readonly queue: Uint8Array[] = [];
  private readonly waiters: Array<(value: IteratorResult<Uint8Array>) => void> = [];
  private readonly listeners = new Set<(error: Error) => void>();
  readonly writes: string[] = [];
  killed = false;
  ended = false;
  polls = 0;
  holdRegister = false;
  readonly pollResponses: string[] = [];

  constructor() {
    this.send('{"version":1}');
  }

  readonly stdin = {
    write: (line: string, callback: (error?: Error | null) => void) => {
      this.writes.push(line);
      const command = JSON.parse(line) as {
        op: string;
        pane?: string;
        launch?: string;
        providerArgs?: string[];
      };
      if (command.op === "register" && !this.holdRegister)
        this.send(
          JSON.stringify({
            capability: "a".repeat(64),
            hookEnvironment: {
              BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: "/private/sock",
              BIGBUD_TERMINAL_HOOK_TOKEN: "a".repeat(64),
              BIGBUD_TERMINAL_HOOK_PANE: command.pane,
              BIGBUD_TERMINAL_HOOK_LAUNCH: command.launch,
            },
            launchArgs: command.providerArgs
              ? ["--settings", '{"hooks":{}}', ...command.providerArgs]
              : null,
          }),
        );
      else if (command.op === "revoke") this.send('{"revoked":true}');
      else if (command.op === "poll") {
        this.polls += 1;
        this.send(
          this.pollResponses.shift() ??
            (this.polls === 1
              ? '{"pane":"1","launch":"2","snapshot":{"revision":"1","status":"finished"},"completedTurn":"3"}'
              : "null"),
        );
      }
      callback();
    },
  };

  readonly stdout: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const chunk = this.queue.shift();
        if (chunk) return Promise.resolve({ done: false, value: chunk });
        if (this.ended) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    }),
  };

  onExit(listener: (error: Error) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  kill(): void {
    this.killed = true;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  exit(): void {
    for (const listener of this.listeners) listener(new Error("companion exited"));
  }

  private send(line: string): void {
    const value = new TextEncoder().encode(`${line}\n`);
    const waiter = this.waiters.shift();
    if (waiter) waiter({ done: false, value });
    else this.queue.push(value);
  }
}

it("routes a fake provider completion only while its PTY generation lease is live", async () => {
  const child = new FakeProviderChild();
  const completed: TerminalFinishedCandidate[] = [];
  const owner = await TerminalHookControlOwner.start({
    executable: "fake-native-agent",
    socketPath: "/private/hook.sock",
    childFactory: () => child,
    pollIntervalMs: 5,
    activity: {
      finished: (_threadId, _terminalId, candidate) =>
        Effect.sync(() => void completed.push(candidate)),
    },
  });
  assert.equal(child.polls, 0, "owner is quiet until a PTY registration exists");
  const retire = await owner.attach({
    runtimeGeneration: "runtime-a",
    threadId: "thread-a",
    terminalId: "terminal-a",
    isCurrent: () => true,
  });
  for (let attempt = 0; attempt < 100 && completed.length === 0; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal(completed.length, 1);
  assert.deepEqual(completed[0]?.agentCompletion, {
    runtimeGeneration: "runtime-a",
    completionId: "2:3",
    proof: "turn",
  });
  await retire();
  await owner.close();
  assert.isTrue(child.killed);
  const operations = child.writes.map((line) => (JSON.parse(line) as { op: string }).op);
  assert.equal(operations[0], "register");
  assert.equal(operations.at(-1), "revoke");
  assert.isTrue(operations.slice(1, -1).every((operation) => operation === "poll"));
});

it("stops polling permanently after the companion exits", async () => {
  const child = new FakeProviderChild();
  const owner = await TerminalHookControlOwner.start({
    executable: "fake-native-agent",
    socketPath: "/private/hook.sock",
    childFactory: () => child,
    pollIntervalMs: 2,
    activity: { finished: () => Effect.void },
  });
  await owner.attach({
    runtimeGeneration: "runtime-a",
    threadId: "thread-a",
    terminalId: "terminal-a",
    isCurrent: () => true,
  });
  child.exit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const pollsAtExit = child.polls;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(child.polls, pollsAtExit);
  await owner.close();
});

it("does not retain a registration when owner shutdown races attach", async () => {
  const child = new FakeProviderChild();
  child.holdRegister = true;
  const owner = await TerminalHookControlOwner.start({
    executable: "fake-native-agent",
    socketPath: "/private/hook.sock",
    childFactory: () => child,
    activity: { finished: () => Effect.void },
  });
  const attach = owner.attach({
    runtimeGeneration: "runtime-a",
    threadId: "thread-a",
    terminalId: "terminal-a",
    isCurrent: () => true,
  });
  await owner.close();
  await rejects(attach);
  assert.isTrue(child.killed);
  assert.deepEqual(
    child.writes.map((line) => JSON.parse(line).op),
    ["register"],
  );
});

it("prepares a scoped Claude child and revokes its registration", async () => {
  const child = new FakeProviderChild();
  const owner = await TerminalHookControlOwner.start({
    executable: "/private/native",
    socketPath: "/private/socket",
    childFactory: () => child,
    activity: { finished: () => Effect.void },
  });
  try {
    const launch = await owner.prepareProvider(
      { runtimeGeneration: "gen", threadId: "thread", terminalId: "pane", isCurrent: () => true },
      { provider: "claude", executable: "/private/claude", args: ["--resume", "fixture"] },
      { PATH: "/bin" },
    );
    assert.deepEqual(launch?.args, ["--settings", '{"hooks":{}}', "--resume", "fixture"]);
    assert.equal(launch?.env.BIGBUD_TERMINAL_HOOK_PANE, "1");
    assert.deepInclude(JSON.parse(child.writes[0]!), {
      completionOnly: false,
      provider: "claude",
      providerArgs: ["--resume", "fixture"],
    });
    await launch?.close();
    assert.isTrue(child.writes.some((line) => JSON.parse(line).op === "revoke"));
  } finally {
    await owner.close();
  }
});

it("revokes a Claude child binding after its native session-end snapshot", async () => {
  const child = new FakeProviderChild();
  child.pollResponses.push(
    '{"pane":"1","launch":"2","snapshot":{"revision":"1","status":"unknown"}}',
  );
  const owner = await TerminalHookControlOwner.start({
    executable: "/private/native",
    socketPath: "/private/socket",
    childFactory: () => child,
    pollIntervalMs: 2,
    activity: { finished: () => Effect.void },
  });
  try {
    const launch = await owner.prepareProvider(
      { runtimeGeneration: "gen", threadId: "thread", terminalId: "pane", isCurrent: () => true },
      { provider: "claude", executable: "/private/claude", args: [] },
      {},
    );
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.writes.some((line) => JSON.parse(line).op === "revoke")) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.isTrue(child.writes.some((line) => JSON.parse(line).op === "revoke"));
    await launch?.close();
  } finally {
    await owner.close();
  }
});
