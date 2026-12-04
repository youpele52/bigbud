import type {
  RemoteAgentTransferFrame,
  TransferEntry,
} from "../remote-agent/remoteAgentProtocol.transfer.ts";

const MAX_CREDIT_WINDOW_BYTES = 16 * 1024 * 1024;
const RELAY_IDLE_TIMEOUT_MS = 5 * 60_000;
const RELAY_IDLE_CHECK_MS = 10_000;

export interface TransferRelayLane {
  readonly incoming: AsyncIterable<RemoteAgentTransferFrame>;
  readonly send: (frame: RemoteAgentTransferFrame) => Promise<void>;
}

export interface TransferRelayInput {
  readonly transferId: Uint8Array;
  readonly sender: TransferRelayLane;
  readonly receiver: TransferRelayLane;
  readonly initialCreditBytes?: number;
  readonly signal?: AbortSignal;
  readonly onManifest?: (entryCount: number, totalBytes: number) => unknown;
  readonly onManifestEntries?: (entries: ReadonlyArray<TransferEntry>) => unknown;
  readonly onFileStarted?: (index: number, entry: TransferEntry, resumeFrom: number) => unknown;
  readonly onFileProgress?: (index: number, literalBytes: number, matchedBytes: number) => unknown;
  readonly onByteCounts?: (literalBytes: number, matchedBytes: number) => unknown;
  readonly onFileSettled?: (
    index: number,
    state: number,
    errorCode: string,
    entry?: TransferEntry,
  ) => unknown;
  readonly stopAfterSettled?: boolean;
  readonly literalOnly?: boolean;
}

export interface TransferRelayResult {
  readonly framesForwarded: number;
  readonly literalBytes: number;
  readonly matchedBytes: number;
}

/** Splices the two agent lanes; only manifest summaries and byte counts are observed. */
export async function relayTransfer(input: TransferRelayInput): Promise<TransferRelayResult> {
  const initialCredit = input.initialCreditBytes ?? 8 * 1024 * 1024;
  if (
    !Number.isSafeInteger(initialCredit) ||
    initialCredit < 0 ||
    initialCredit > MAX_CREDIT_WINDOW_BYTES
  ) {
    throw new RangeError("invalid transfer relay credit window");
  }
  const controller = new AbortController();
  let complete!: () => void;
  const settled = new Promise<void>((resolve) => (complete = resolve));
  const abortFromCaller = () => {
    controller.abort(input.signal?.reason);
    complete();
  };
  input.signal?.addEventListener("abort", abortFromCaller, { once: true });
  if (input.signal?.aborted) controller.abort(input.signal.reason);
  const senderIterator = input.sender.incoming[Symbol.asyncIterator]();
  const receiverIterator = input.receiver.incoming[Symbol.asyncIterator]();
  const counters = { framesForwarded: 0, literalBytes: 0, matchedBytes: 0 };
  let lastFrameAt = Date.now();
  let idleTimedOut = false;
  const idleTimer = setInterval(() => {
    if (Date.now() - lastFrameAt < RELAY_IDLE_TIMEOUT_MS) return;
    idleTimedOut = true;
    controller.abort(new Error("Transfer lanes have been idle too long."));
    complete();
  }, RELAY_IDLE_CHECK_MS);
  idleTimer.unref?.();
  const fileSizes = new Map<number, number>();
  const entriesByIndex = new Map<number, TransferEntry>();
  const blockSizes = new Map<number, number>();
  const settledEntries = new Set<number>();
  let manifestComplete = false;
  let manifestEntries = 0;
  let manifestBytes = 0;
  let granted = initialCredit;
  let sent = 0;

  const forward = async (
    iterator: AsyncIterator<RemoteAgentTransferFrame>,
    destination: TransferRelayLane,
    direction: "sender" | "receiver",
  ): Promise<void> => {
    while (!controller.signal.aborted) {
      const next = await iterator.next();
      if (next.done) return;
      lastFrameAt = Date.now();
      let frame = rewriteTransferId(next.value, input.transferId);
      if (input.literalOnly && direction === "receiver" && frame.type === "transferFileRequest") {
        frame = { ...frame, value: { ...frame.value, basis: 1, blockSize: 0 } };
      }
      if (frame.type === "transferManifest" && direction === "sender") {
        const bytes = frame.value.entries.reduce((sum, entry) => sum + entry.size, 0);
        for (const entry of frame.value.entries) {
          fileSizes.set(entry.index, entry.size);
          entriesByIndex.set(entry.index, entry);
        }
        await input.onManifestEntries?.(frame.value.entries);
        manifestEntries += frame.value.entries.length;
        manifestBytes += bytes;
        manifestComplete = frame.value.last;
        await input.onManifest?.(manifestEntries, manifestBytes);
        if (manifestComplete && settledEntries.size >= manifestEntries) complete();
      }
      if (frame.type === "transferFileRequest" && direction === "receiver") {
        if (frame.value.blockSize > 0) blockSizes.set(frame.value.index, frame.value.blockSize);
        const entry = entriesByIndex.get(frame.value.index);
        if (entry) await input.onFileStarted?.(frame.value.index, entry, frame.value.resumeFrom);
      }
      if (frame.type === "transferDelta" && direction === "sender") {
        let literalBytes = 0;
        let matchedBytes = 0;
        for (const operation of frame.value.ops) {
          if (operation.kind === "literal") {
            literalBytes += operation.literal.byteLength;
          } else {
            const blockSize = blockSizes.get(frame.value.index);
            const fileSize = fileSizes.get(frame.value.index);
            if (blockSize === undefined || fileSize === undefined) {
              throw new Error("transfer copy arrived without a known basis size");
            }
            for (let offset = 0; offset < operation.copy.count; offset += 1) {
              const block = operation.copy.block + offset;
              const blockOffset = block * blockSize;
              matchedBytes += Math.max(0, Math.min(blockSize, fileSize - blockOffset));
            }
          }
        }
        if (sent + literalBytes > granted) {
          throw new Error("transfer sender exceeded granted literal credit");
        }
        sent += literalBytes;
        counters.literalBytes += literalBytes;
        counters.matchedBytes += matchedBytes;
        await input.onFileProgress?.(frame.value.index, literalBytes, matchedBytes);
        await input.onByteCounts?.(counters.literalBytes, counters.matchedBytes);
      }
      if (frame.type === "transferFileResult" && direction === "receiver") {
        settledEntries.add(frame.value.index);
        await input.onFileSettled?.(
          frame.value.index,
          frame.value.state,
          frame.value.errorCode,
          entriesByIndex.get(frame.value.index),
        );
        if (manifestComplete && settledEntries.size >= manifestEntries) complete();
        continue;
      }
      if (frame.type === "transferCredit" && direction === "receiver") {
        granted += frame.value.bytes;
        if (!Number.isSafeInteger(granted) || granted > MAX_CREDIT_WINDOW_BYTES + sent) {
          throw new Error("transfer receiver granted an invalid credit amount");
        }
      }
      await destination.send(frame);
      counters.framesForwarded += 1;
    }
  };

  try {
    const senderPump = forward(senderIterator, input.receiver, "sender");
    const receiverPump = forward(receiverIterator, input.sender, "receiver");
    if (input.stopAfterSettled)
      await Promise.race([Promise.all([senderPump, receiverPump]), settled]);
    else await Promise.race([senderPump, receiverPump]);
  } finally {
    clearInterval(idleTimer);
    controller.abort();
    input.signal?.removeEventListener("abort", abortFromCaller);
    await Promise.allSettled([
      Promise.resolve(senderIterator.return?.()),
      Promise.resolve(receiverIterator.return?.()),
    ]);
  }
  if (idleTimedOut) throw new Error("Transfer relay timed out waiting for lane activity.");
  return counters;
}

function rewriteTransferId(
  frame: RemoteAgentTransferFrame,
  transferId: Uint8Array,
): RemoteAgentTransferFrame {
  if (frame.type === "transferSweepRequest" || frame.type === "transferSweepResponse") {
    return frame;
  }
  return { ...frame, value: { ...frame.value, transferId } } as RemoteAgentTransferFrame;
}
