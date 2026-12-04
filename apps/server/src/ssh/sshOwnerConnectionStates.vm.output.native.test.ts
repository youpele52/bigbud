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
 * 16 output-heavy panes on one host (each prints continuously, so its output poll stays at full
 * rate) for 60 s, past the old 4096-request ledger of the owner, then all 16 closed at once. Records, value-free: every bound-target failure by method
 * and owner code (sent or never sent), close timings, owner latency and the request rate.
 */
const PANES = 16;
const STREAM_MS = 60_000;
/** About 45 KiB/s per pane, like a busy build log: enough to keep every poll at full rate. */
const NOISY = "while :; do seq 1 200; sleep 0.02; done\n";

it.skipIf(!vmEnabled)(
  "P2: 16 output-heavy panes stream, then all close cleanly",
  { timeout: 240_000 },
  async () => {
    await withVmOwner(async () => {
      const counts = new Map<string, number>();
      const failures: CallFailures = new Map();
      const port = makeProductionTerminalPort(countingRead(counts, failures));
      const id = vmDescriptor("key").targetId;
      const controller = new AbortController();
      const open = async (index: number) => {
        const input = {
          pane: { threadId: `out-thread-${index}`, terminalId: `out-term-${index}` },
          targetId: id,
          cwd: vmConfig!.cwd,
          cols: 80,
          rows: 24,
          shell: "/bin/sh",
        };
        const binding = await port.prepareOpen(input, controller.signal);
        const attachment = await port.open(input, binding, controller.signal);
        let bytes = 0;
        const errors: string[] = [];
        const stopData = attachment.process.onData((data) => (bytes += data.length));
        const stopError =
          attachment.process.onError?.((error) => errors.push(error.message)) ?? (() => {});
        attachment.process.write(NOISY);
        return { binding, bytes: () => bytes, errors, stop: () => (stopData(), stopError()) };
      };
      await probeLatency(sleep(200));
      const panes = await Promise.all(Array.from({ length: PANES }, (_, index) => open(index)));
      const before = new Map(counts);
      const streaming = await probeLatency(sleep(STREAM_MS));
      const polls = (name: string) => (counts.get(name) ?? 0) - (before.get(name) ?? 0);
      const requestsPerSecond = Math.round(
        (polls("replaySshOwnerTerminal") + polls("proofTerminalStatus")) / (STREAM_MS / 1_000),
      );
      const streamedKiB = Math.round(panes.reduce((sum, pane) => sum + pane.bytes(), 0) / 1024);
      const closeMs: number[] = [];
      const closes = await Promise.allSettled(
        panes.map(async (pane) => {
          const started = performance.now();
          try {
            return await port.close(pane.binding, controller.signal);
          } finally {
            closeMs.push(performance.now() - started);
            pane.stop();
          }
        }),
      );
      controller.abort();
      const closeErrors: Record<string, number> = {};
      for (const result of closes)
        if (result.status === "rejected") {
          const message = String((result.reason as Error)?.message ?? "other").slice(0, 60);
          closeErrors[message] = (closeErrors[message] ?? 0) + 1;
        }
      await record({
        kind: "P2",
        panes: PANES,
        streamedKiB,
        requestsPerSecond,
        ownerLatencyStreamingMs: streaming,
        closed: closes.filter((result) => result.status === "fulfilled").length,
        closeErrors,
        closeMs: {
          p50: Math.round(percentile(closeMs, 0.5)),
          max: Math.round(Math.max(...closeMs)),
        },
        paneErrors: panes
          .flatMap((pane) => pane.errors)
          .reduce<Record<string, number>>((tally, message) => {
            const key = message.slice(0, 60);
            tally[key] = (tally[key] ?? 0) + 1;
            return tally;
          }, {}),
        failures: Object.fromEntries(failures),
      });
      expect(closes.every((result) => result.status === "fulfilled")).toBe(true);
      expect(Object.keys(failures)).toEqual([]);
      expect(panes.flatMap((pane) => pane.errors)).toEqual([]);
    });
  },
);
