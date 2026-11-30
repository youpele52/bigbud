import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import {
  sleep,
  vmConfig,
  vmDescriptor,
  vmEnabled,
  withVmOwner,
} from "./sshOwnerConnectionStates.vm.fixture.ts";
import {
  type CallFailures,
  countingRead,
  percentile,
  probeLatency,
} from "./sshOwnerConnectionStates.vm.probe.ts";
import { makeProductionTerminalPort } from "./sshOwnerProductionTerminal.ts";

/**
 * Review measurements on the VM (value-free): owner queue latency while 16 panes open at once
 * on one host (terminal open waits for the remote login inside the owner's dispatch) and while
 * 16 panes sit idle (each pane polls its output), plus the idle request rate.
 */
const PANES = 16;

it.skipIf(!vmEnabled)(
  "P1: owner latency while 16 panes open at once, and while 16 panes sit idle",
  { timeout: 180_000 },
  async () => {
    await withVmOwner(async () => {
      const counts = new Map<string, number>();
      const failures: CallFailures = new Map();
      const port = makeProductionTerminalPort(countingRead(counts, failures));
      const id = vmDescriptor("key").targetId;
      const controller = new AbortController();
      const open = async (index: number) => {
        const input = {
          pane: { threadId: `perf-thread-${index}`, terminalId: `perf-term-${index}` },
          targetId: id,
          cwd: vmConfig!.cwd,
          cols: 80,
          rows: 24,
          shell: "/bin/sh",
        };
        const started = performance.now();
        const binding = await port.prepareOpen(input, controller.signal);
        const attachment = await port.open(input, binding, controller.signal);
        const stop = attachment.process.onData(() => {});
        return { binding, stop, ms: performance.now() - started };
      };
      await probeLatency(sleep(200)); // warm the target (connect, master)
      const opening = Promise.all(Array.from({ length: PANES }, (_, index) => open(index)));
      const duringOpen = await probeLatency(opening);
      const panes = await opening;
      await sleep(2_000); // past the panes' hot polls
      const before = new Map(counts);
      const idleWindow = sleep(5_000);
      const duringIdle = await probeLatency(idleWindow);
      const polls = (name: string) => (counts.get(name) ?? 0) - (before.get(name) ?? 0);
      const idleRequestsPerSecond = Math.round(
        (polls("replaySshOwnerTerminal") + polls("proofTerminalStatus")) / 5,
      );
      for (const pane of panes) pane.stop();
      const closed = await Promise.allSettled(
        panes.map((pane) => port.close(pane.binding, controller.signal)),
      );
      controller.abort();
      await record({
        kind: "P1",
        panes: PANES,
        openMs: {
          p50: Math.round(
            percentile(
              panes.map((pane) => pane.ms),
              0.5,
            ),
          ),
          max: Math.round(Math.max(...panes.map((pane) => pane.ms))),
        },
        ownerLatencyDuringOpenMs: duringOpen,
        ownerLatencyIdleMs: duringIdle,
        idleRequestsPerSecond,
        closed: closed.filter((result) => result.status === "fulfilled").length,
        failures: Object.fromEntries(failures),
      });
      expect(panes.length).toBe(PANES);
      expect(closed.every((result) => result.status === "fulfilled")).toBe(true);
    });
  },
);
