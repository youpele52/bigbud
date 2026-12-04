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
 * Phase 7 flood gap: 16 panes on one host print far faster than their replay polls can drain the
 * owner's 64 KiB per-pane ring. Each pane must skip the lost output with a visible notice, keep
 * running (it still answers a command afterwards) and close cleanly. Value-free evidence: notices,
 * pane errors, answers, close timings, owner latency and request rate.
 */
const PANES = 16;
const NOTICE = "[bigbud: some output was skipped";
const FLOODS = {
  /** An endless shell loop, stopped with Ctrl-C after `ms`. */
  loop: { command: "while :; do echo bigbud-flood-line-0123456789abcdef; done\n", ms: 20_000 },
  /** 50 MB as fast as `yes` can write it; ends by itself. */
  yes: { command: "yes | head -c 50000000\n", ms: 0 },
} as const;

for (const [name, flood] of Object.entries(FLOODS))
  it.skipIf(!vmEnabled)(
    `F-${name}: 16 flooding panes skip output with a notice, keep running and close`,
    { timeout: 300_000 },
    async () => {
      await withVmOwner(async () => {
        const counts = new Map<string, number>();
        const failures: CallFailures = new Map();
        const port = makeProductionTerminalPort(countingRead(counts, failures));
        const id = vmDescriptor("key").targetId;
        const controller = new AbortController();
        const open = async (index: number) => {
          const input = {
            pane: { threadId: `flood-thread-${index}`, terminalId: `flood-term-${index}` },
            targetId: id,
            cwd: vmConfig!.cwd,
            cols: 80,
            rows: 24,
            shell: "/bin/sh",
          };
          const binding = await port.prepareOpen(input, controller.signal);
          const attachment = await port.open(input, binding, controller.signal);
          let text = "";
          let bytes = 0;
          let notices = 0;
          const errors: string[] = [];
          const stopData = attachment.process.onData((data) => {
            bytes += data.length;
            // Keep a bounded tail: enough to find the answer and count notices as they arrive.
            text = (text + data).slice(-8_192);
            if (data.includes(NOTICE)) notices += 1;
          });
          const stopError =
            attachment.process.onError?.((error) => errors.push(error.message)) ?? (() => {});
          attachment.process.write(flood.command);
          /** Stops the flood if it is endless, then asks the shell a question only it answers. */
          const answer = async () => {
            if (flood.ms > 0) attachment.process.write("\x03");
            await sleep(500);
            const token = `flood-$((40+2))-done-${index}`;
            const expected = `flood-42-done-${index}\r\n`;
            attachment.process.write(`echo ${token}\n`);
            const deadline = Date.now() + 120_000;
            while (!text.includes(expected) && Date.now() < deadline && errors.length === 0)
              await sleep(100);
            return text.includes(expected);
          };
          return {
            binding,
            answer,
            bytes: () => bytes,
            notices: () => notices,
            errors,
            stop: () => (stopData(), stopError()),
          };
        };
        await probeLatency(sleep(200));
        const panes = await Promise.all(Array.from({ length: PANES }, (_, index) => open(index)));
        const before = new Map(counts);
        const started = performance.now();
        const flooding = await probeLatency(sleep(flood.ms || 1_000));
        const answered = await Promise.all(panes.map((pane) => pane.answer()));
        const floodMs = Math.round(performance.now() - started);
        const polls = (key: string) => (counts.get(key) ?? 0) - (before.get(key) ?? 0);
        const closeMs: number[] = [];
        const closes = await Promise.allSettled(
          panes.map(async (pane) => {
            const begun = performance.now();
            try {
              return await port.close(pane.binding, controller.signal);
            } finally {
              closeMs.push(performance.now() - begun);
              pane.stop();
            }
          }),
        );
        controller.abort();
        const paneErrors = panes
          .flatMap((pane) => pane.errors)
          .reduce<Record<string, number>>((tally, message) => {
            const key = message.slice(0, 60);
            tally[key] = (tally[key] ?? 0) + 1;
            return tally;
          }, {});
        const notices = panes.map((pane) => pane.notices());
        await record({
          kind: `F-${name}`,
          panes: PANES,
          floodMs,
          shownKiB: Math.round(panes.reduce((sum, pane) => sum + pane.bytes(), 0) / 1024),
          replaysPerSecond: Math.round(polls("replaySshOwnerTerminal") / (floodMs / 1_000)),
          ownerLatencyFloodingMs: flooding,
          panesWithNotice: notices.filter((count) => count > 0).length,
          noticesPerPane: { min: Math.min(...notices), max: Math.max(...notices) },
          answered: answered.filter(Boolean).length,
          closed: closes.filter((result) => result.status === "fulfilled").length,
          closeMs: {
            p50: Math.round(percentile(closeMs, 0.5)),
            max: Math.round(Math.max(...closeMs)),
          },
          paneErrors,
          failures: Object.fromEntries(failures),
        });
        expect(paneErrors).toEqual({});
        expect(answered.every(Boolean)).toBe(true);
        expect(closes.every((result) => result.status === "fulfilled")).toBe(true);
        expect(Object.keys(failures)).toEqual([]);
        expect(notices.some((count) => count > 0)).toBe(true);
      });
    },
  );
