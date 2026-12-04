import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientTerminal } from "./sshOwnerClient.codec.terminal.ts";
import { makeSshOwnerClientTerminalAdapter } from "./sshOwnerClient.terminalAdapter.ts";
import { skippedOutputNotice } from "./sshOwnerClient.terminalAdapter.skip.ts";

/**
 * Attach gap: a backend restart reattaches a pane whose owner ring overran while nobody polled
 * it. An interactive reattach skips the evicted prefix like a live poll does; a first attach, a
 * non-interactive (fixture) cut, a foreign lease, a malformed gap reply and real loss still fail.
 */
const targetId = "proof-target";
const lease = Buffer.alloc(32, 1);
const ownerEpoch = Buffer.alloc(32, 2);
const targetGeneration = Buffer.alloc(32, 3);
const signal = new AbortController().signal;
const live = {
  lease,
  pid: 42,
  live: true,
  sample: Buffer.alloc(0),
  birthGeneration: targetGeneration,
};
type Chunk = { sequence: number; data: Uint8Array };
const chunk = (sequence: number, data: string): Chunk => ({ sequence, data: Buffer.from(data) });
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
type Reply = ReturnType<typeof cut> | ReturnType<typeof gap>;
const durableBinding = {
  targetId,
  leaseId: lease.toString("hex"),
  ownerEpoch: ownerEpoch.toString("hex"),
  targetGeneration: targetGeneration.toString("hex"),
};
const input = {
  targetId,
  pane: { threadId: "thread", terminalId: "pane" },
  cwd: "/",
  cols: 80,
  rows: 24,
};

function makeOwner(replies: Reply[]) {
  return {
    ownerEpoch,
    prepareSshOwnerTerminal: vi.fn(async () => ({ lease, ownerEpoch, targetGeneration })),
    cancelSshOwnerTerminalReservation: vi.fn(async () => {}),
    openReservedSshOwnerTerminal: vi.fn(async () => live),
    proofTerminalStatus: vi.fn(async (): Promise<SshOwnerClientTerminal> => live),
    closeSshOwnerTerminal: vi.fn(async () => ({ ...live, live: false })),
    writeSshOwnerTerminalInput: vi.fn(async () => live),
    resizeSshOwnerTerminal: vi.fn(async () => live),
    replaySshOwnerTerminal: vi.fn(
      async (_lease: Uint8Array, after: number): Promise<Reply> => replies.shift() ?? cut(after),
    ),
  };
}
type Owner = ReturnType<typeof makeOwner>;

/** The production shape: an interactive client adopting a lease from an earlier backend. */
function interactiveAdapter(replies: Reply[]) {
  const owner = makeOwner(replies);
  const client = { withOwner: <A>(use: (o: Owner) => Promise<A>) => use(owner) };
  return { owner, port: makeSshOwnerClientTerminalAdapter(client, targetId, true).port };
}

describe("interactive reattach after a ring overrun", () => {
  it("skips to the first retained chunk, writes the notice and keeps the pane running", async () => {
    const { owner, port } = interactiveAdapter([gap(40, 41), cut(39, [chunk(40, "tail")])]);
    const attachment = await port.reattach(durableBinding, signal);
    // The cut is not from birth: local history must not be replaced by it.
    expect(attachment.recoveredHistoryFromStart).toBeUndefined();
    const text: string[] = [];
    const onError = vi.fn();
    attachment.process.onData((data) => text.push(data));
    attachment.process.onError?.(onError);
    try {
      await vi.waitFor(() => expect(text.join("")).toContain("tail"));
      expect(text.join("")).toBe(`${skippedOutputNotice(1)}tail`);
      expect(owner.replaySshOwnerTerminal.mock.calls.slice(0, 3).map(([, after]) => after)).toEqual(
        [0, 39, 40],
      );
      expect(onError).not.toHaveBeenCalled();
    } finally {
      attachment.process.detach();
    }
  });

  it("still claims history from start for a gap-free reattach", async () => {
    const { port } = interactiveAdapter([cut(0, [chunk(1, "all")])]);
    const attachment = await port.reattach(durableBinding, signal);
    expect(attachment).toMatchObject({ recoveredHistoryFromStart: true });
    attachment.process.detach();
  });

  it("finishes an exited pane after the skip notice", async () => {
    const { owner, port } = interactiveAdapter([gap(7)]);
    owner.proofTerminalStatus.mockResolvedValue({ ...live, live: false });
    const attachment = await port.reattach(durableBinding, signal);
    const text: string[] = [];
    const onExit = vi.fn();
    attachment.process.onData((data) => text.push(data));
    attachment.process.onExit(onExit);
    await vi.waitFor(() => expect(onExit).toHaveBeenCalledOnce());
    expect(text).toEqual([skippedOutputNotice(1)]);
  });

  it.each([
    {
      name: "foreign lease",
      reply: { ...gap(9), lease: Buffer.alloc(32, 9) },
      error: "came from another session",
    },
    {
      name: "gap reply with chunks",
      reply: { ...gap(5, 7), chunks: [chunk(5, "x")] },
      error: "could not be verified",
    },
    { name: "retention past the next sequence", reply: gap(5, 4), error: "could not be verified" },
    { name: "gap flag without a cursor jump", reply: gap(1), error: "could not be verified" },
  ])("refuses a $name", async ({ reply, error }) => {
    const { port } = interactiveAdapter([reply]);
    await expect(port.reattach(durableBinding, signal)).rejects.toThrow(error);
  });

  it("does not hide a lost owner as a skip", async () => {
    const { owner, port } = interactiveAdapter([]);
    owner.replaySshOwnerTerminal.mockRejectedValueOnce(new Error("owner restarted"));
    await expect(port.reattach(durableBinding, signal)).rejects.toThrow("owner restarted");
  });
});

describe("strict attach cuts", () => {
  it("fails a first interactive attach that starts after a gap", async () => {
    const owner = makeOwner([gap(40, 41)]);
    const client = { withOwner: <A>(use: (o: Owner) => Promise<A>) => use(owner) };
    const { port } = makeSshOwnerClientTerminalAdapter(client, targetId);
    const binding = await port.prepareOpen(input, signal);
    await expect(port.open(input, binding, signal)).rejects.toThrow("lost part of its output");
  });

  it("fails a non-interactive (fixture) reattach that starts after a gap", async () => {
    const owner = makeOwner([gap(40, 41)]);
    const { port } = makeSshOwnerClientTerminalAdapter(owner, targetId, true);
    await expect(port.reattach(durableBinding, signal)).rejects.toThrow("lost part of its output");
  });
});
