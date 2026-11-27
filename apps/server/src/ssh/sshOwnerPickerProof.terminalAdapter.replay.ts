import type { PtySequencedData } from "../terminal/Services/PTY.ts";
import type { PickerProofTerminalReplay } from "./sshOwnerPickerProof.codec.terminal.ts";
import { makeTerminalWitnessFilter } from "./sshOwnerTerminalWitness.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

const MAX_REPLAY_BYTES = 64 * 1024;
const POLL_MS = 25;
/**
 * An idle pane (no output) polls less often, doubling up to this. Output or input resets it to
 * `POLL_MS`. Sixteen idle panes on one host then cost ~40 replay requests/s, not ~640.
 */
export const IDLE_POLL_MAX_MS = 400;
/** Empty polls at full rate after any output or input, before the idle backoff starts. */
const HOT_POLLS = 8;
const MAX_POLL_RETRIES = 8;
const POLL_BACKOFF_MAX_MS = 2_000;
const TRANSIENT_POLL_CODES: ReadonlySet<string> = new Set(["ownerBusy", "connectionTimedOut"]);

/** A poll refused for timing (busy queue, a reconnect still settling), not a lost terminal. */
export const isTransientPollFailure = (cause: unknown) =>
  cause instanceof PickerProofOwnerError && TRANSIENT_POLL_CODES.has(cause.code);

export function verifyProofTerminalReplay(
  lease: Uint8Array,
  afterSequence: number,
  receipt: PickerProofTerminalReplay,
) {
  const { gap, firstRetainedSequence, nextSequence, chunks } = receipt;
  if (!Buffer.from(receipt.lease).equals(lease))
    throw new Error("The replay does not match the proof PTY lease.");
  if (gap || firstRetainedSequence > afterSequence + 1)
    throw new Error("The proof terminal replay has a gap.");
  if (
    !Number.isSafeInteger(firstRetainedSequence) ||
    firstRetainedSequence < 1 ||
    !Number.isSafeInteger(nextSequence) ||
    nextSequence < afterSequence + 1 ||
    chunks.length !== nextSequence - afterSequence - 1 ||
    chunks.length > MAX_REPLAY_BYTES
  )
    throw new Error("The proof terminal replay cut is invalid.");
  let bytes = 0;
  for (const [index, chunk] of chunks.entries()) {
    bytes += chunk.data.byteLength;
    if (
      chunk.sequence !== afterSequence + index + 1 ||
      !chunk.data.byteLength ||
      bytes > MAX_REPLAY_BYTES
    )
      throw new Error("The proof terminal replay cut is invalid.");
  }
  return receipt;
}

type VerifiedCut = ReturnType<typeof verifyProofTerminalReplay>;

/** Proof-only byte replay, not a screen snapshot. Keep one decoder and a contiguous output cursor. */
export function makeProofTerminalOutput(
  initial: VerifiedCut & { readonly final?: boolean },
  poll: (afterSequence: number) => Promise<typeof initial> | undefined,
  fail: (cause: unknown) => void,
  finish?: () => void,
) {
  const text = new Set<(data: string) => void>();
  const sequenced = new Set<(event: PtySequencedData) => void>();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  // The output starts at the lease's first byte: drop the owner's login launch witness line.
  const witness = makeTerminalWitnessFilter();
  let afterSequence = 0;
  let buffered: typeof initial | undefined = initial;
  let offset = 0;
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listening = () => !stopped && (text.size > 0 || sequenced.size > 0);
  let retries = 0;
  let nextDelay = POLL_MS;
  let quietPolls = 0;
  let nudged = false;
  const idleDelay = () =>
    quietPolls <= HOT_POLLS
      ? POLL_MS
      : Math.min(IDLE_POLL_MAX_MS, POLL_MS * 2 ** (quietPolls - HOT_POLLS));
  const schedule = (delay: number) => {
    if (!listening() || running || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      running = true;
      nextDelay = POLL_MS;
      void drain()
        .then((delivered) => {
          retries = 0;
          quietPolls = delivered > 0 || nudged ? 0 : quietPolls + 1;
          nudged = false;
          nextDelay = idleDelay();
        })
        .catch((cause: unknown) => {
          // A busy pipe or a slow reconnect is not a dead terminal: poll again, backing off.
          if (isTransientPollFailure(cause) && retries < MAX_POLL_RETRIES) {
            nextDelay = Math.min(POLL_BACKOFF_MAX_MS, POLL_MS * 2 ** ++retries);
            return;
          }
          fail(cause);
        })
        .finally(() => {
          running = false;
          schedule(nextDelay);
        });
    }, delay);
    timer.unref();
  };
  /** Delivers the next cut; returns how many chunks it carried. */
  async function drain(): Promise<number> {
    if (!listening()) return 0;
    if (!buffered) {
      const pending = poll(afterSequence);
      if (!pending) return 0;
      const received = await pending;
      if (stopped) return 0;
      buffered = received;
    }
    const cut = buffered;
    const delivered = cut.chunks.length - offset;
    while (listening() && offset < cut.chunks.length) {
      const chunk = cut.chunks[offset++]!;
      const data = witness.push(decoder.decode(chunk.data, { stream: true }));
      afterSequence = chunk.sequence;
      for (const callback of sequenced) callback({ sequence: chunk.sequence, data });
      if (data) for (const callback of text) callback(data);
    }
    if (offset === cut.chunks.length) {
      buffered = undefined;
      offset = 0;
      if (cut.final && !stopped) {
        const tail = witness.push(decoder.decode()) + witness.flush();
        if (tail) for (const callback of text) callback(tail);
        finish?.();
      }
    }
    return delivered;
  }
  function subscribe<A>(callbacks: Set<(data: A) => void>, callback: (data: A) => void) {
    if (!stopped) {
      callbacks.add(callback);
      schedule(0);
    }
    return () => callbacks.delete(callback);
  }
  return {
    /** Input or a resize may produce output soon: poll at full rate again, now. */
    nudge() {
      quietPolls = 0;
      if (running) {
        nudged = true;
        return;
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule(0);
    },
    onData: (callback: (data: string) => void) => subscribe(text, callback),
    onSequencedData: (callback: (event: PtySequencedData) => void) =>
      subscribe(sequenced, callback),
    stop() {
      stopped = true;
      clearTimeout(timer);
      buffered = undefined;
      text.clear();
      sequenced.clear();
    },
  };
}
