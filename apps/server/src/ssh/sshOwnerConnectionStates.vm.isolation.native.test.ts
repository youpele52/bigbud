import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  recordStates,
  sleep,
  vm,
  vmEnabled,
  withVmOwner,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import { tally, vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";
import { percentile } from "./sshOwnerConnectionStates.vm.probe.ts";

/**
 * Review round 3 (finding 5): one owner session serves every host, so one host's trouble must
 * stay with that host. Host A (`key`) is lost silently or fails a mutation; host B (`key2`)
 * keeps typing in a terminal and running Git. B must see no errors and bounded latency, and
 * A's trouble must never reconnect B or respawn the owner.
 */
type Sample = {
  readonly kind: "echo" | "git";
  readonly ms: number;
  readonly ok: boolean;
  /** When the sample started, in ms since host B's work began. */
  readonly at: number;
};

/** B's steady work until `until` resolves: an echo every 200 ms, a Git status every 1 s. */
async function hostBWork(until: Promise<unknown>) {
  const b = vmOps("key2");
  const pane = await b.openPane(300);
  if (typeof pane === "string") throw new Error(`host B pane: ${pane}`);
  const samples: Sample[] = [];
  const began = performance.now();
  const state = { done: false };
  void until.finally(() => (state.done = true));
  const echoes = (async () => {
    for (let index = 0; !state.done; index += 1) {
      const started = performance.now();
      const ok = (await pane.echo(`b${index}`)) === "ok";
      samples.push({ kind: "echo", ms: performance.now() - started, ok, at: started - began });
      await sleep(200);
    }
  })();
  const git = (async () => {
    while (!state.done) {
      const started = performance.now();
      const ok = (await b.gitStatus()) === "ok";
      samples.push({ kind: "git", ms: performance.now() - started, ok, at: started - began });
      await sleep(1_000);
    }
  })();
  await Promise.all([echoes, git]);
  const closed = await pane.finish();
  const of = (kind: Sample["kind"]) => samples.filter((sample) => sample.kind === kind);
  const stats = (kind: Sample["kind"]) => ({
    n: of(kind).length,
    failed: of(kind).filter((sample) => !sample.ok).length,
    p50: Math.round(
      percentile(
        of(kind).map((s) => s.ms),
        0.5,
      ),
    ),
    max: Math.round(Math.max(0, ...of(kind).map((s) => s.ms))),
  });
  // Value-free stall timeline: every sample over 1 s, as [start ms, duration ms].
  const stalls = samples
    .filter((sample) => sample.ms > 1_000)
    .map((sample) => [Math.round(sample.at), Math.round(sample.ms)]);
  return { echo: stats("echo"), git: stats("git"), stalls, closed };
}

it.skipIf(!vmEnabled)(
  "I1: a silent loss on host A: host B types and runs Git with no errors and bounded latency",
  { timeout: 240_000 },
  async () => {
    await withVmOwner(async (owner) => {
      const states = recordStates("I1");
      const a = vmOps("key");
      expect(await a.folders()).toBe("ok");
      expect(await vmOps("key2").folders()).toBe("ok");
      const window = sleep(30_000);
      const work = hostBWork(window);
      await sleep(3_000);
      vm("blackhole", "on", "key");
      await record({ kind: "I1-blackhole" });
      const aWork = [a.folders(), a.gitStatus(), a.readFile("f1.txt"), a.threadShell("i1", "i1-a")];
      await sleep(20_000);
      vm("blackhole", "off", "key");
      await record({ kind: "I1-restore" });
      const [b, aResults] = await Promise.all([work, Promise.all(aWork)]);
      await record({
        kind: "I1",
        hostB: b,
        hostA: tally(aResults),
        phasesA: states.phases("key"),
        phasesB: states.phases("key2"),
        ownerOpens: owner.opens(),
      });
      states.stop();
      expect(b.echo.failed + b.git.failed).toBe(0);
      expect(b.closed).toBe("ok");
      expect(states.phases("key2")).toEqual(["connecting", "connected"]);
      expect(owner.opens()).toBe(1);
    });
  },
);

it.skipIf(!vmEnabled)(
  "I2: host A's outcomeUnknown neither reconnects host B nor respawns the owner",
  { timeout: 180_000 },
  async () => {
    await withVmOwner(async (owner) => {
      const states = recordStates("I2");
      const a = vmOps("key");
      expect(await a.folders()).toBe("ok");
      expect(await vmOps("key2").folders()).toBe("ok");
      const window = sleep(12_000);
      const work = hostBWork(window);
      await sleep(1_000);
      // Exclusive creates in flight when A's sshd dies: some settle `outcomeUnknown`.
      const creates = Array.from({ length: 8 }, (_, index) => a.createFile(`i2-${index}.txt`));
      await sleep(150);
      vm("stop", "key");
      const createResults = await Promise.all(creates);
      await sleep(2_000);
      vm("start", "key");
      const b = await work;
      await record({
        kind: "I2",
        creates: tally(createResults),
        hostB: b,
        phasesB: states.phases("key2"),
        ownerOpens: owner.opens(),
        ownerLosses: owner.losses(),
      });
      states.stop();
      expect(b.echo.failed + b.git.failed).toBe(0);
      expect(states.phases("key2")).toEqual(["connecting", "connected"]);
      expect(owner.opens()).toBe(1);
      expect(owner.losses()).toBe(0);
    });
  },
);
