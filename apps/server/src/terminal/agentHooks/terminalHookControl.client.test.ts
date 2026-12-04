import { assert, it } from "@effect/vitest";
import { rejects } from "node:assert/strict";
import { TerminalHookControlClient } from "./terminalHookControl.client.ts";
import type { TerminalHookControlChild } from "./terminalHookControl.protocol.ts";

class FakeChild implements TerminalHookControlChild {
  private readonly queue: Uint8Array[] = [];
  private readonly waiters: Array<(value: IteratorResult<Uint8Array>) => void> = [];
  private readonly listeners = new Set<(error: Error) => void>();
  readonly writes: string[] = [];
  killed = false;
  idle = false;
  statusOnly = false;
  constructor() {
    this.send('{"version":1}');
  }
  readonly stdin = {
    write: (data: string, callback: (error?: Error | null) => void) => {
      this.writes.push(data);
      callback();
      this.send(this.replyFor(data));
    },
  };
  readonly stdout: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        const chunk = this.queue.shift();
        if (chunk) return Promise.resolve({ done: false, value: chunk });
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
  }
  send(line: string): void {
    const value = new TextEncoder().encode(`${line}\n`);
    const waiter = this.waiters.shift();
    if (waiter) waiter({ done: false, value });
    else this.queue.push(value);
  }
  private replyFor(request: string): string {
    const command = JSON.parse(request) as { op: string };
    if (command.op === "register")
      return JSON.stringify({
        capability: "a".repeat(64),
        hookEnvironment: {
          BIGBUD_TERMINAL_HOOK_CALLBACK_SOCKET: "/private/callback.sock",
          BIGBUD_TERMINAL_HOOK_TOKEN: "a".repeat(64),
          BIGBUD_TERMINAL_HOOK_PANE: "7",
          BIGBUD_TERMINAL_HOOK_LAUNCH: "9",
        },
        launchArgs: null,
      });
    if (command.op === "revoke") return '{"revoked":true}';
    if (command.op === "poll") {
      if (this.idle) return "null";
      if (this.statusOnly)
        return '{"pane":"7","launch":"9","snapshot":{"revision":"2","status":"working"},"completedTurn":null}';
      return '{"pane":"7","launch":"9","snapshot":{"revision":"2","status":"finished"},"completedTurn":"3"}';
    }
    return "null";
  }
}

it("starts without sending a command, registers and serializes control requests", async () => {
  const fake = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => fake,
  });
  const registration = await client.registerLaunch("7", "9", true, {
    provider: "codex",
    executable: "/bin/codex",
    args: ["--resume", "session"],
    cwd: "/work",
  });
  const capability = registration.capability;
  assert.equal(registration.hookEnvironment.BIGBUD_TERMINAL_HOOK_TOKEN, capability);
  assert.equal(registration.hookEnvironment.BIGBUD_TERMINAL_HOOK_PANE, "7");
  assert.isNull(registration.launchArgs);
  assert.deepInclude(JSON.parse(fake.writes[0]!), {
    provider: "codex",
    providerArgs: ["--resume", "session"],
    cwd: "/work",
  });
  const event = await client.poll();
  await client.revoke("7", "9");
  assert.equal(capability, "a".repeat(64));
  assert.equal(event?.completedTurn, "3");
  assert.deepEqual(
    fake.writes.map((line) => JSON.parse(line).op),
    ["register", "poll", "revoke"],
  );
  fake.statusOnly = true;
  assert.isUndefined((await client.poll())?.completedTurn);
  fake.idle = true;
  assert.isNull(await client.poll());
  assert.isNull(await client.snapshot("7"));
  client.close();
  assert.isTrue(fake.killed);
});

it("kills the child when a response is malformed", async () => {
  const fake = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => fake,
  });
  fake.send("not-json");
  await rejects(client.poll());
  assert.isTrue(fake.killed);
});

it("kills the child when a JSON line exceeds the protocol bound", async () => {
  const fake = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => fake,
  });
  fake.send(`${"x".repeat(4_096)}\n`);
  await rejects(client.poll());
  assert.isTrue(fake.killed);
});

it("kills the child when a response deadline expires", async () => {
  const fake = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => fake,
    deadlineMs: 5,
  });
  fake.stdin.write = (_data, callback) => callback();
  await rejects(client.poll());
  assert.isTrue(fake.killed);
});

it("keeps the companion alive after local request rejection or native refusal", async () => {
  const fake = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => fake,
  });
  try {
    await rejects(
      client.registerLaunch("7", "9", false, {
        provider: "claude",
        executable: "/bin/claude",
        args: ["\\".repeat(3000)],
      }),
      /exceeded limit/,
    );
    assert.equal(fake.writes.length, 0);
    const write = fake.stdin.write;
    fake.stdin.write = (_data, callback) => {
      callback();
      fake.send('{"refused":true}');
    };
    await rejects(
      client.registerLaunch("7", "9", false, {
        provider: "claude",
        executable: "/bin/claude",
        args: [],
      }),
      /registration refused/,
    );
    fake.stdin.write = write;
    assert.isFalse(fake.killed);
    assert.equal(await client.register("7", "9", true), "a".repeat(64));
    assert.equal((await client.poll())?.completedTurn, "3");
  } finally {
    client.close();
  }
});

function delayedGreeting(fake: FakeChild, delayMs: number): TerminalHookControlChild {
  const stdout = fake.stdout[Symbol.asyncIterator]();
  let first = true;
  return {
    stdin: fake.stdin,
    kill: () => fake.kill(),
    onExit: (listener) => fake.onExit(listener),
    stdout: {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          if (first) {
            first = false;
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          return stdout.next();
        },
      }),
    },
  };
}

it("gives the one-time greeting its own startup deadline", async () => {
  const slow = new FakeChild();
  const client = await TerminalHookControlClient.start("native", "/private/hook.sock", {
    childFactory: () => delayedGreeting(slow, 40),
    deadlineMs: 5,
    startupDeadlineMs: 1_000,
  });
  assert.isFalse(slow.killed);
  client.close();

  const late = new FakeChild();
  await rejects(
    TerminalHookControlClient.start("native", "/private/hook.sock", {
      childFactory: () => delayedGreeting(late, 40),
      startupDeadlineMs: 5,
    }),
    /deadline/,
  );
  assert.isTrue(late.killed);
});
