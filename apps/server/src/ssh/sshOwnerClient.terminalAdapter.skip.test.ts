import { afterEach, describe, expect, it, vi } from "vitest";

import type { PtySequencedData } from "../terminal/Services/PTY.ts";
import type { SshOwnerClientTerminal } from "./sshOwnerClient.codec.terminal.ts";
import { makeSshOwnerClientTerminalAdapter } from "./sshOwnerClient.terminalAdapter.ts";
import {
  makeSshOwnerTerminalOutput,
  verifySshOwnerTerminalReplay,
} from "./sshOwnerClient.terminalAdapter.replay.ts";
import {
  SKIP_NOTICE_INTERVAL_MS,
  SKIP_RESET,
  skippedOutputNotice,
} from "./sshOwnerClient.terminalAdapter.skip.ts";

/**
 * Phase 7 flood gap: a pane printing faster than its replay polls drain the owner's 64 KiB ring
 * used to end with "the proof terminal replay has a gap". An interactive pane now skips the lost
 * chunks, writes one dim notice and keeps running; every other failure still ends the pane.
 */
const lease = Buffer.alloc(32, 1);
type Chunk = { sequence: number; data: Uint8Array };
const chunk = (sequence: number, data: string | number[]): Chunk => ({
  sequence,
  data: typeof data === "string" ? Buffer.from(data) : Uint8Array.from(data),
});
const cut = (afterSequence: number, chunks: Chunk[] = []) => ({
  lease,
  firstRetainedSequence: 1,
  nextSequence: afterSequence + chunks.length + 1,
  chunks,
  gap: false,
});
/** The owner's gap reply: no chunks, retention starts at `first`. */
const gap = (first: number, next = first) => ({
  lease,
  firstRetainedSequence: first,
  nextSequence: next,
  chunks: [] as Chunk[],
  gap: true,
});

afterEach(() => vi.useRealTimers());

function collect(output: ReturnType<typeof makeSshOwnerTerminalOutput>) {
  const text: string[] = [];
  const events: PtySequencedData[] = [];
  output.onData((data) => text.push(data));
  output.onSequencedData((event) => events.push(event));
  return { text, events };
}

describe("makeProofTerminalOutput gap skipping", () => {
  it("jumps the cursor, writes one notice at a safe boundary and keeps polling", async () => {
    vi.useFakeTimers();
    const replies = [gap(10, 11), cut(9, [chunk(10, "after")])];
    const poll = vi.fn(async (after: number) => replies.shift() ?? cut(after));
    const fail = vi.fn();
    // The first cut ends inside a UTF-8 character and an escape sequence.
    const output = makeSshOwnerTerminalOutput(
      cut(0, [chunk(1, [0x1b, 0x5b, 0x33, 0xe2])]),
      poll,
      fail,
    );
    const { text, events } = collect(output);
    await vi.advanceTimersByTimeAsync(200);
    output.stop();
    expect(fail).not.toHaveBeenCalled();
    const notice = skippedOutputNotice(1);
    expect(text).toEqual(["\x1b[3", notice, "after"]);
    expect(notice.startsWith("\x18\x1b[0m\r\n\x1b[2m[bigbud: some output was skipped - ")).toBe(
      true,
    );
    expect(notice.startsWith(SKIP_RESET)).toBe(true);
    expect(notice.endsWith("\x1b[0m\r\n")).toBe(true);
    expect(events.slice(0, 3)).toEqual([
      { sequence: 1, data: "\x1b[3" },
      { sequence: 9, data: notice },
      { sequence: 10, data: "after" },
    ]);
    expect(poll.mock.calls.slice(0, 3).map(([after]) => after)).toEqual([1, 9, 10]);
  });

  it("coalesces repeated skips into one notice per second that counts them", async () => {
    vi.useFakeTimers();
    let first = 10;
    const poll = vi.fn(async () => gap((first += 10)));
    const output = makeSshOwnerTerminalOutput(cut(0), poll, () => {});
    const { text } = collect(output);
    await vi.advanceTimersByTimeAsync(SKIP_NOTICE_INTERVAL_MS - 50);
    const visible = () => text.filter((data) => data.includes("[bigbud:"));
    expect(visible()).toEqual([skippedOutputNotice(1)]);
    const skipped = poll.mock.calls.length;
    expect(skipped).toBeGreaterThan(5);
    // Every later skip still gets the invisible reset.
    expect(text.filter((data) => data === SKIP_RESET)).toHaveLength(skipped - 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(visible()).toHaveLength(2);
    expect(visible()[1]).toMatch(/skipped \d+ times -/);
    output.stop();
  });

  it("polls again at once while behind, then pauses after the catch-up budget", async () => {
    vi.useFakeTimers();
    const full = (after: number) => cut(after, [chunk(after + 1, "x".repeat(40 * 1024))]);
    const poll = vi.fn(async (after: number) => full(after));
    const output = makeSshOwnerTerminalOutput(cut(0), poll, () => {});
    output.onData(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    output.stop();
    // A fixed 25 ms cadence polls 40 times a second. Catching up adds four immediate polls
    // after each paced one, and the budget still forces a 25 ms pause every fifth poll.
    expect(poll.mock.calls.length).toBeGreaterThan(100);
    expect(poll.mock.calls.length).toBeLessThanOrEqual((1_000 / 25) * 5);
    const cursors = poll.mock.calls.map(([after]) => after);
    expect(cursors).toEqual(cursors.map((_, index) => index));
  });
});

describe("verifyProofTerminalReplay skipGap", () => {
  it("accepts only a well-formed gap, and only when asked", () => {
    expect(() => verifySshOwnerTerminalReplay(lease, 0, gap(5))).toThrow("lost part of its output");
    expect(verifySshOwnerTerminalReplay(lease, 0, gap(5), true)).toEqual(gap(5));
    expect(() =>
      verifySshOwnerTerminalReplay(lease, 0, { ...gap(5, 7), chunks: [chunk(5, "x")] }, true),
    ).toThrow("could not be verified");
    expect(() => verifySshOwnerTerminalReplay(lease, 0, gap(5, 4), true)).toThrow(
      "could not be verified",
    );
    // A gap flag whose retention does not lie past the cursor is not a skip.
    expect(() => verifySshOwnerTerminalReplay(lease, 4, gap(5), true)).toThrow(
      "could not be verified",
    );
    expect(() =>
      verifySshOwnerTerminalReplay(lease, 0, { ...gap(5), lease: Buffer.alloc(32, 9) }, true),
    ).toThrow("came from another session");
  });
});

describe("interactive adapter", () => {
  const live = { lease, pid: 42, live: true, sample: Buffer.alloc(0) };
  const input = {
    targetId: "proof-target",
    pane: { threadId: "thread", terminalId: "pane" },
    cwd: "/",
    cols: 80,
    rows: 24,
  };
  const signal = new AbortController().signal;
  async function open(replays: Array<ReturnType<typeof cut> | ReturnType<typeof gap>>) {
    const owner = {
      ownerEpoch: Buffer.alloc(32, 2),
      prepareSshOwnerTerminal: vi.fn(async () => ({
        lease,
        ownerEpoch: Buffer.alloc(32, 2),
        targetGeneration: Buffer.alloc(32, 3),
      })),
      cancelSshOwnerTerminalReservation: vi.fn(async () => {}),
      openReservedSshOwnerTerminal: vi.fn(async () => live),
      proofTerminalStatus: vi.fn(async (): Promise<SshOwnerClientTerminal> => live),
      closeSshOwnerTerminal: vi.fn(async () => ({ ...live, live: false })),
      writeSshOwnerTerminalInput: vi.fn(async () => live),
      resizeSshOwnerTerminal: vi.fn(async () => live),
      replaySshOwnerTerminal: vi.fn(
        async (_lease: Uint8Array, after: number) => replays.shift() ?? cut(after),
      ),
    };
    const client = { withOwner: <A>(use: (o: typeof owner) => Promise<A>) => use(owner) };
    const { port } = makeSshOwnerClientTerminalAdapter(client, input.targetId);
    const binding = await port.prepareOpen(input, signal);
    const { process } = await port.open(input, binding, signal);
    const text: string[] = [];
    const onError = vi.fn();
    process.onData((data) => text.push(data));
    process.onError?.(onError);
    return { owner, process, text, onError, port, binding };
  }

  it("keeps a flooded pane running, then writes and closes normally", async () => {
    const { owner, process, text, onError, port, binding } = await open([
      cut(0, [chunk(1, "start ")]),
      gap(40, 41),
      cut(39, [chunk(40, "tail")]),
    ]);
    await vi.waitFor(() => expect(text.join("")).toContain("tail"));
    expect(text.join("")).toBe(`start ${skippedOutputNotice(1)}tail`);
    process.write("ls\r");
    await vi.waitFor(() =>
      expect(owner.writeSshOwnerTerminalInput).toHaveBeenCalledWith(lease, 1, Buffer.from("ls\r")),
    );
    process.kill();
    await vi.waitFor(async () =>
      expect(await port.status(binding, signal)).toMatchObject({ state: "exited" }),
    );
    expect(onError).not.toHaveBeenCalled();
  });

  it("still ends the pane for a foreign lease or a lost owner", async () => {
    const foreign = await open([cut(0), { ...gap(9), lease: Buffer.alloc(32, 9) }]);
    await vi.waitFor(() => expect(foreign.onError).toHaveBeenCalledOnce());
    expect(foreign.onError.mock.calls[0]![0].message).toContain("came from another session");
    foreign.process.detach();

    const lost = await open([]);
    lost.owner.replaySshOwnerTerminal.mockRejectedValueOnce(new Error("owner restarted"));
    await vi.waitFor(() => expect(lost.onError).toHaveBeenCalledOnce());
    expect(lost.text.join("")).not.toContain("[bigbud:");
    lost.process.detach();
  });
});
