import type { PtySequencedData } from "../terminal/Services/PTY.ts";
import type { SshOwnerClientTerminalReplay } from "./sshOwnerClient.codec.terminal.ts";
import { makeTerminalWitnessFilter } from "./sshOwnerTerminalWitness.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { makeSkippedOutputNotices } from "./sshOwnerClient.terminalAdapter.skip.ts";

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
/** A cut this large (or a gap) means the pane outruns the poll rate: poll again at once. */
const CATCH_UP_BYTES = MAX_REPLAY_BYTES / 2;
/** Immediate polls in a row before one `POLL_MS` pause (bounds owner requests per pane). */
const MAX_CATCH_UP_POLLS = 4;
const TRANSIENT_POLL_CODES: ReadonlySet<string> = new Set(["ownerBusy", "connectionTimedOut"]);

/** A poll refused for timing (busy queue, a reconnect still settling), not a lost terminal. */
export const isTransientPollFailure = (cause: unknown) =>
  cause instanceof SshOwnerClientOwnerError && TRANSIENT_POLL_CODES.has(cause.code);

/**
 * `skipGap` (interactive live polls and reattaches only): a ring overrun is a cursor jump to the
 * first retained chunk, not a failure. A first attach, a proof cut or a malformed cut still fails.
 */
export function verifySshOwnerTerminalReplay(
  lease: Uint8Array,
  afterSequence: number,
  receipt: SshOwnerClientTerminalReplay,
  skipGap = false,
) {
  const { gap, firstRetainedSequence, nextSequence, chunks } = receipt;
  if (!Buffer.from(receipt.lease).equals(lease))
    throw new Error("The terminal's output came from another session, so it was stopped.");
  if (gap || firstRetainedSequence > afterSequence + 1) {
    if (!skipGap) throw new Error("The terminal lost part of its output, so it was stopped.");
    if (
      !Number.isSafeInteger(nextSequence) ||
      !Number.isSafeInteger(firstRetainedSequence) ||
      firstRetainedSequence <= afterSequence + 1 ||
      firstRetainedSequence > nextSequence ||
      chunks.length
    )
      throw new Error("The terminal's output could not be verified, so it was stopped.");
    return receipt;
  }
  if (
    !Number.isSafeInteger(firstRetainedSequence) ||
    firstRetainedSequence < 1 ||
    !Number.isSafeInteger(nextSequence) ||
    nextSequence < afterSequence + 1 ||
    chunks.length !== nextSequence - afterSequence - 1 ||
    chunks.length > MAX_REPLAY_BYTES
  )
    throw new Error("The terminal's output could not be verified, so it was stopped.");
  let bytes = 0;
  for (const [index, chunk] of chunks.entries()) {
    bytes += chunk.data.byteLength;
    if (
      chunk.sequence !== afterSequence + index + 1 ||
      !chunk.data.byteLength ||
      bytes > MAX_REPLAY_BYTES
    )
      throw new Error("The terminal's output could not be verified, so it was stopped.");
  }
  return receipt;
}

type VerifiedCut = ReturnType<typeof verifySshOwnerTerminalReplay>;

/** Proof-only byte replay, not a screen snapshot. Keep one decoder and a contiguous output cursor. */
export function makeSshOwnerTerminalOutput(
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
  const notices = makeSkippedOutputNotices();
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
  let catchUpPolls = 0;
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
        .then(({ chunks, bytes, skipped }) => {
          retries = 0;
          quietPolls = chunks > 0 || skipped || nudged ? 0 : quietPolls + 1;
          nudged = false;
          const behind = skipped || bytes >= CATCH_UP_BYTES;
          catchUpPolls = behind && catchUpPolls < MAX_CATCH_UP_POLLS ? catchUpPolls + 1 : 0;
          nextDelay = catchUpPolls > 0 ? 0 : idleDelay();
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
  const emit = (sequence: number, data: string) => {
    afterSequence = sequence;
    for (const callback of sequenced) callback({ sequence, data });
    if (data) for (const callback of text) callback(data);
  };
  /**
   * Jumps past chunks the owner's ring evicted. Bytes held across the cut (a split UTF-8
   * character, a possible witness prefix) belong to lost output and are dropped.
   */
  const skipTo = (sequence: number) => {
    decoder.decode();
    witness.flush();
    emit(sequence, notices.skip());
  };
  /** Delivers the next cut; returns how many chunks and bytes it carried and if it skipped. */
  async function drain() {
    const result = { chunks: 0, bytes: 0, skipped: false };
    if (!listening()) return result;
    if (!buffered) {
      const pending = poll(afterSequence);
      if (!pending) return result;
      const received = await pending;
      if (stopped) return result;
      buffered = received;
    }
    const cut = buffered;
    if (offset === 0 && cut.firstRetainedSequence > afterSequence + 1) {
      // Only an interactive poll or reattach verifies a gap cut (`skipGap`); it has no chunks.
      skipTo(cut.firstRetainedSequence - 1);
      result.skipped = true;
    }
    result.chunks = cut.chunks.length - offset;
    while (listening() && offset < cut.chunks.length) {
      const chunk = cut.chunks[offset++]!;
      result.bytes += chunk.data.byteLength;
      const data = witness.push(decoder.decode(chunk.data, { stream: true }));
      emit(chunk.sequence, data);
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
    return result;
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
