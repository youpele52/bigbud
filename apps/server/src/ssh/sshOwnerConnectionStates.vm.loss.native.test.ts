import { execFileSync } from "node:child_process";

import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  recordStates,
  sleep,
  vm,
  vmConfig,
  vmEnabled,
  withVmOwner,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import { tally, vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";
import { resetProductionTargetConnection } from "./sshOwnerProductionPicker.ts";

/** Phase 7 on a Linux VM: owner loss under load, and a loss long enough to give up. */
const lines = (tag: string, count: number) =>
  Array.from({ length: count }, (_, index) => Number(vm("count", "threads.log", `${tag}${index}`)));

/** Local `ssh` processes that belong to this run's owner state (orphaned masters after a kill). */
const localSsh = () =>
  execFileSync("/bin/ps", ["-axo", "args="], { encoding: "utf8" })
    .split("\n")
    .filter((args) => args.startsWith("/usr/bin/ssh ") && args.includes(vmConfig!.stateRoot))
    .length;

it.skipIf(!vmEnabled)(
  "S4: owner killed mid-load: reads and queued work run once on the respawned owner",
  { timeout: 240_000 },
  async () => {
    await withVmOwner(async (owner) => {
      const states = recordStates("S4");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      // Four slow commands fill the per-target lease cap; eight more queue behind them.
      const slow = Array.from({ length: 4 }, (_, index) =>
        ops.threadShell(`s4-slow-${index}`, `s4-slow${index}`, 3),
      );
      await sleep(1_500);
      const queued = Array.from({ length: 8 }, (_, index) =>
        ops.threadShell(`s4-q-${index}`, `s4-q${index}`),
      );
      const reads = [ops.folders(), ops.gitStatus(), ops.readFile("f1.txt"), ops.gitInside()];
      const sshBefore = localSsh();
      const killed = Date.now();
      owner.kill();
      await record({ kind: "S4-kill" });
      const afterKill = [ops.folders(), ops.gitStatus(), ops.readFile("f2.txt")];
      // New panes opened while the owner respawns (about 1 s) wait for it, then open.
      const panesDuring = [ops.terminal(96), ops.terminal(97)];
      const [slowResults, queuedResults, readResults, afterResults, panesResults] =
        await Promise.all([
          Promise.all(slow),
          Promise.all(queued),
          Promise.all(reads),
          Promise.all(afterKill),
          Promise.all(panesDuring),
        ]);
      const settledMs = Date.now() - killed;
      await sleep(4_000);
      const after = await Promise.all([ops.folders(), ops.gitStatus(), ops.terminal(94)]);
      const slowRuns = lines("s4-slow", 4);
      const queuedRuns = lines("s4-q", 8);
      await record({
        kind: "S4",
        slow: tally(slowResults),
        slowRuns: tally(slowRuns.map(String)),
        queued: tally(queuedResults),
        queuedRuns: tally(queuedRuns.map(String)),
        reads: tally(readResults),
        afterKill: tally(afterResults),
        panesDuringRespawn: tally(panesResults),
        after: tally(after),
        settledMs,
        losses: owner.losses(),
        opens: owner.opens(),
        localSshBefore: sshBefore,
        localSshAfter: localSsh(),
        phases: states.phases("key"),
      });
      states.stop();
      expect(owner.opens()).toBe(2);
      expect([...slowRuns, ...queuedRuns].every((count) => count <= 1)).toBe(true);
      expect(tally(readResults)).toEqual({ ok: 4 });
      expect(tally(afterResults)).toEqual({ ok: 3 });
      expect(tally(panesResults)).toEqual({ ok: 2 });
      expect(tally(after)).toEqual({ ok: 3 });
      expect(states.phases("key").at(-1)).toBe("connected");
    });
  },
);

it.skipIf(!vmEnabled)(
  "S5: a silent loss that outlasts every attempt: disconnected, fail fast, manual Reconnect",
  { timeout: 420_000 },
  async () => {
    await withVmOwner(async () => {
      const states = recordStates("S5");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      vm("blackhole", "on", "key");
      const started = Date.now();
      await record({ kind: "S5-blackhole" });
      const during = [ops.folders(), ops.gitStatus(), ops.readFile("f1.txt")];
      const deadline = Date.now() + 300_000;
      while (states.phases("key").at(-1) !== "disconnected" && Date.now() < deadline)
        await sleep(500);
      const disconnectedMs = Date.now() - started;
      const duringResults = await Promise.all(during);
      const fastStart = Date.now();
      const fast = await ops.gitStatus();
      const fastMs = Date.now() - fastStart;
      // While the host is unreachable it is never shown connected (after the first connect).
      const outage = states.phases("key").slice(2);
      vm("blackhole", "off", "key");
      await record({ kind: "S5-restore", ms: Date.now() - started });
      await resetProductionTargetConnection(ops.id);
      const after = await Promise.all([ops.folders(), ops.gitStatus(), ops.terminal(95)]);
      await record({
        kind: "S5",
        during: tally(duringResults),
        disconnectedMs,
        fast,
        fastMs,
        after: tally(after),
        events: states.events.map((event) => `${event.ms}:${event.phase}:${event.reason ?? ""}`),
      });
      states.stop();
      expect(states.phases("key")).toContain("disconnected");
      expect(outage).not.toContain("connected");
      expect(fastMs).toBeLessThan(500);
      expect(tally(after)).toEqual({ ok: 3 });
      expect(states.phases("key").at(-1)).toBe("connected");
    });
  },
);
