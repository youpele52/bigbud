import { afterEach, expect, it, vi } from "vitest";

import {
  IDLE_POLL_MAX_MS,
  makeSshOwnerTerminalOutput,
} from "./sshOwnerClient.terminalAdapter.replay.ts";

/**
 * Review finding: every pane polled its owner every 25 ms whether or not it printed anything
 * (16 idle panes on one host: ~640 requests/s). An idle pane now backs off to
 * `IDLE_POLL_MAX_MS`; output or input brings it back to 25 ms at once.
 */
const lease = Buffer.alloc(32, 1);
const empty = (afterSequence: number) => ({
  lease,
  firstRetainedSequence: 1,
  nextSequence: afterSequence + 1,
  chunks: [] as Array<{ sequence: number; data: Uint8Array }>,
  gap: false,
});

afterEach(() => vi.useRealTimers());

it("an idle pane backs off to the idle ceiling, and input resets it at once", async () => {
  vi.useFakeTimers();
  const poll = vi.fn(async (afterSequence: number) => empty(afterSequence));
  const output = makeSshOwnerTerminalOutput(empty(0), poll, () => {});
  output.onData(() => {});
  await vi.advanceTimersByTimeAsync(10_000);
  // 8 polls at 25 ms, then 50 → 100 → 200 → 400 ms and every 400 ms after: ~35 in 10 s, not 400.
  expect(poll.mock.calls.length).toBeGreaterThan(20);
  expect(poll.mock.calls.length).toBeLessThan(10_000 / IDLE_POLL_MAX_MS + 16);
  const before = poll.mock.calls.length;
  output.nudge();
  // After input it polls at once and then at full rate again (25 ms).
  await vi.advanceTimersByTimeAsync(110);
  expect(poll.mock.calls.length).toBe(before + 5);
  output.stop();
});

it("a pane that prints keeps polling at full rate", async () => {
  vi.useFakeTimers();
  let next = 1;
  const poll = vi.fn(async (afterSequence: number) => ({
    ...empty(afterSequence),
    nextSequence: afterSequence + 2,
    chunks: [{ sequence: (next = afterSequence + 1), data: Buffer.from("x") }],
  }));
  const output = makeSshOwnerTerminalOutput(empty(0), poll, () => {});
  output.onData(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  expect(next).toBeGreaterThan(30);
  output.stop();
});
