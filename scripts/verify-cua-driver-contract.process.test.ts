import { describe, expect, it } from "vitest";

import {
  CONTRACT_STDERR_TAIL_BYTES,
  drainContractChild,
  stopAndAwaitContractChild,
  stopContractChildrenThenCleanup,
  waitForContractDaemon,
} from "./verify-cua-driver-contract.process.ts";
import { FakeContractChild } from "./verify-cua-driver-contract.test.helpers.ts";

describe("verify-cua-driver-contract process hygiene", () => {
  it("waits for every child to exit before the cleanup callback runs", async () => {
    const events: Array<string> = [];
    const proxy = new FakeContractChild();
    const daemon = new FakeContractChild();
    for (const [name, child] of [
      ["proxy", proxy],
      ["daemon", daemon],
    ] as const) {
      child.onSignal = (signal) => {
        events.push(`${name}:${signal}`);
        setTimeout(() => {
          events.push(`${name}:exit`);
          child.exit(null, signal ?? null);
        }, 5);
      };
    }
    await stopContractChildrenThenCleanup([proxy, daemon], () => {
      events.push("cleanup");
    });
    expect(events).toEqual([
      "proxy:SIGTERM",
      "proxy:exit",
      "daemon:SIGTERM",
      "daemon:exit",
      "cleanup",
    ]);
  });

  it("escalates to SIGKILL after the grace period and still awaits exit", async () => {
    const child = new FakeContractChild();
    child.onSignal = (signal) => {
      if (signal === "SIGKILL") setImmediate(() => child.exit(null, "SIGKILL"));
    };
    await stopAndAwaitContractChild(child, { graceMs: 5, killMs: 50 });
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(child.signalCode).toBe("SIGKILL");
  });

  it("does not signal an already exited child", async () => {
    const child = new FakeContractChild();
    child.exit(0, null);
    await stopAndAwaitContractChild(child);
    expect(child.signals).toEqual([]);
  });

  it("does not signal a child that never started", async () => {
    const child = new FakeContractChild();
    child.pid = undefined;
    await stopAndAwaitContractChild(child);
    expect(child.signals).toEqual([]);
  });

  it("skips cleanup while a child refuses to exit", async () => {
    const child = new FakeContractChild();
    child.onSignal = () => undefined;
    let cleaned = false;
    await expect(
      stopContractChildrenThenCleanup(
        [child],
        () => {
          cleaned = true;
        },
        { graceMs: 5, killMs: 5 },
      ),
    ).rejects.toThrow(/Skipped cleanup: .*did not exit after SIGKILL/);
    expect(cleaned).toBe(false);
  });

  it("drains stdout and keeps only a bounded stderr tail", () => {
    const child = new FakeContractChild();
    const { stderrTail } = drainContractChild(child, { drainStdout: true });
    child.stderr.write("a".repeat(CONTRACT_STDERR_TAIL_BYTES));
    child.stderr.write("tail-end");
    expect(stderrTail()).toHaveLength(CONTRACT_STDERR_TAIL_BYTES);
    expect(stderrTail().endsWith("tail-end")).toBe(true);
    expect(child.stdout.readableFlowing).toBe(true);
    child.emit("error", new Error("spawn EACCES"));
    expect(stderrTail().endsWith("spawn EACCES")).toBe(true);
  });
});

function clock() {
  let now = 1_000;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("waitForContractDaemon", () => {
  it("bounds every status call by the time left on one absolute deadline", async () => {
    const time = clock();
    const budgets: Array<number> = [];
    await expect(
      waitForContractDaemon({
        daemon: new FakeContractChild(),
        deadlineAt: 2_500,
        stderrTail: () => "stderr",
        now: time.now,
        sleep: time.sleep,
        status: async (timeoutMs) => {
          budgets.push(timeoutMs);
          time.advance(timeoutMs);
          return false;
        },
      }),
    ).rejects.toThrow("Cua Driver daemon did not become ready. stderr");
    expect(budgets[0]).toBe(1_000);
    expect(budgets.every((budget) => budget > 0 && budget <= 1_000)).toBe(true);
    expect(time.now()).toBeLessThanOrEqual(2_500);
  });

  it("returns once status succeeds and treats a status failure as not ready", async () => {
    const time = clock();
    let calls = 0;
    await waitForContractDaemon({
      daemon: new FakeContractChild(),
      deadlineAt: 5_000,
      stderrTail: () => "",
      now: time.now,
      sleep: time.sleep,
      status: async () => {
        calls += 1;
        if (calls === 1) throw new Error("status timed out");
        return calls === 3;
      },
    });
    expect(calls).toBe(3);
  });

  it("fails immediately when the daemon exits early", async () => {
    const daemon = new FakeContractChild();
    daemon.exit(1, null);
    await expect(
      waitForContractDaemon({
        daemon,
        deadlineAt: Date.now() + 10_000,
        stderrTail: () => "bind failed",
        status: async () => true,
      }),
    ).rejects.toThrow("Cua Driver daemon exited early. bind failed");
  });
});
