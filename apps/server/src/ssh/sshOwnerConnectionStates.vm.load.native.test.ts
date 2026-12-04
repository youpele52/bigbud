import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  recordStates,
  sleep,
  vm,
  vmAuths,
  vmEnabled,
  withVmOwner,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import { tally, vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";

/** Phase 7 on a Linux VM: realistic parallel load, a hard host drop and a silent network loss. */
type Ops = ReturnType<typeof vmOps>;

/** One burst of mixed work as many threads, panes and panels would send it. */
function burst(ops: Ops, tag: string, size: { threads: number; terminals: number }) {
  const work: Array<Promise<string>> = [];
  const add = (label: string, result: Promise<string>) =>
    work.push(result.then((outcome) => (outcome === "ok" ? "ok" : `${label}:${outcome}`)));
  for (let index = 0; index < size.threads; index += 1) {
    add("shell", ops.threadShell(`${tag}-thread-${index}`, `${tag}-t${index}`));
    add("git", ops.gitStatus());
    add("folders", ops.folders());
    add("read", ops.readFile("f2.txt"));
    if (index % 2 === 0) {
      add("git", ops.gitInside());
      add("create", ops.createFile(`${tag}-${index}.txt`));
    }
  }
  // Every pane on the host is open at the same time (each its own owner lease and session).
  const panes = ops.terminalsTogether(size.terminals, 0);
  for (let index = 0; index < size.terminals; index += 1)
    add(
      "terminal",
      panes.then(({ outcomes }) => outcomes[index]!),
    );
  return { all: Promise.all(work), panesLive: panes.then(({ live }) => live) };
}

const ranOnce = (tag: string, threads: number) =>
  Array.from({ length: threads }, (_, index) =>
    Number(vm("count", "threads.log", `${tag}-t${index}`)),
  );

it.skipIf(!vmEnabled)(
  "S1: 16 threads, 8 terminals, Git and Files in parallel: zero failures, no state churn",
  { timeout: 180_000 },
  async () => {
    await withVmOwner(async () => {
      const states = recordStates("S1");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      const authsBefore = vmAuths("key");
      const started = Date.now();
      const run = burst(ops, "s1", { threads: 16, terminals: 8 });
      const results = await run.all;
      const ms = Date.now() - started;
      const panesLive = await run.panesLive;
      const authentications = vmAuths("key") - authsBefore;
      const runs = ranOnce("s1", 16);
      const created = Number(vm("files", "s1-*.txt"));
      await record({
        kind: "S1",
        requests: results.length,
        tally: tally(results),
        ms,
        threadRuns: tally(runs.map(String)),
        filesCreated: created,
        panesLiveTogether: panesLive,
        authentications,
        phases: states.phases("key"),
      });
      states.stop();
      expect(tally(results)).toEqual({ ok: results.length });
      expect(panesLive).toBe(8);
      // One master carries the burst; only overflow past sshd MaxSessions and the 2 panes past
      // the master's share dial their own (the previous run: 73 authentications).
      expect(authentications).toBeLessThanOrEqual(16);
      expect(runs.every((count) => count === 1)).toBe(true);
      expect(created).toBe(8);
      expect(states.phases("key")).toEqual(["connecting", "connected"]);
    });
  },
);

it.skipIf(!vmEnabled)(
  "S2: sshd killed mid-burst and back after 3 s: reads complete, unsafe work never runs twice",
  { timeout: 240_000 },
  async () => {
    await withVmOwner(async () => {
      const states = recordStates("S2");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      // Slow thread commands are in flight on the host when it goes away.
      const slow = Array.from({ length: 4 }, (_, index) =>
        ops.threadShell(`s2-slow-${index}`, `s2-slow${index}`, 2),
      );
      const pending = burst(ops, "s2", { threads: 8, terminals: 4 }).all;
      await sleep(400);
      vm("stop", "key");
      await record({ kind: "S2-drop" });
      // Reads issued while the host is down, and new panes while the owner may be respawning.
      const during = [ops.folders(), ops.gitStatus(), ops.readFile("f3.txt")];
      const panesDuring = Promise.all([ops.terminal(92), ops.terminal(93)]);
      await sleep(3_000);
      vm("start", "key");
      await record({ kind: "S2-restore" });
      const [results, slowResults, duringResults, panesDuringResults] = await Promise.all([
        pending,
        Promise.all(slow),
        Promise.all(during),
        panesDuring,
      ]);
      const after = await Promise.all([ops.folders(), ops.gitStatus(), ops.terminal(90)]);
      const slowRuns = Array.from({ length: 4 }, (_, index) =>
        Number(vm("count", "threads.log", `s2-slow${index}`)),
      );
      const burstRuns = ranOnce("s2", 8);
      await record({
        kind: "S2",
        burst: tally(results),
        slow: tally(slowResults),
        slowRuns: tally(slowRuns.map(String)),
        burstRuns: tally(burstRuns.map(String)),
        duringDrop: tally(duringResults),
        panesDuringDrop: tally(panesDuringResults),
        after: tally(after),
        phases: states.phases("key"),
        sshd: vm("log", "key"),
      });
      states.stop();
      expect(slowRuns.every((count) => count <= 1)).toBe(true);
      expect(burstRuns.every((count) => count <= 1)).toBe(true);
      expect(tally(duringResults)).toEqual({ ok: 3 });
      // A new pane is never refused as host loss while the owner respawns.
      expect(panesDuringResults).not.toContain("hostLost");
      expect(tally(after)).toEqual({ ok: 3 });
      expect(states.phases("key").at(-1)).toBe("connected");
    });
  },
);

it.skipIf(!vmEnabled)(
  "S3: a silent 20 s network loss (packets dropped, no RST): reads wait and complete",
  { timeout: 300_000 },
  async () => {
    await withVmOwner(async () => {
      const states = recordStates("S3");
      const ops = vmOps("key");
      expect(await ops.folders()).toBe("ok");
      vm("blackhole", "on", "key");
      await record({ kind: "S3-blackhole" });
      const started = Date.now();
      const reads = [ops.folders(), ops.gitStatus(), ops.readFile("f1.txt")];
      const unsafe = ops.threadShell("s3-thread", "s3-t0");
      await sleep(20_000);
      vm("blackhole", "off", "key");
      await record({ kind: "S3-restore", ms: Date.now() - started });
      const results = await Promise.all(reads);
      const unsafeResult = await unsafe;
      const settledMs = Date.now() - started;
      const after = await Promise.all([ops.folders(), ops.gitStatus(), ops.terminal(91)]);
      const runs = Number(vm("count", "threads.log", "s3-t0"));
      await record({
        kind: "S3",
        reads: tally(results),
        unsafe: unsafeResult,
        unsafeRuns: runs,
        settledMs,
        after: tally(after),
        phases: states.phases("key"),
      });
      states.stop();
      expect(runs).toBeLessThanOrEqual(1);
      // Reads, the folder list included, wait behind the reconnect instead of timing out.
      expect(tally(results)).toEqual({ ok: 3 });
      expect(tally(after)).toEqual({ ok: 3 });
      expect(states.phases("key").at(-1)).toBe("connected");
    });
  },
);
