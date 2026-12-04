import { createHash } from "node:crypto";

import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";

export const TRANSFER_LITERAL_MAX_BYTES = 256 * 1024;
export const TRANSFER_DELTA_BATCH_MAX_BYTES = 768 * 1024;
const OP_OVERHEAD_BYTES = 16;

export class TransferSourceChangedError extends Error {
  constructor(
    readonly expectedBytes: number,
    readonly actualBytes: number,
  ) {
    super(`Transfer source changed: expected ${expectedBytes} bytes, read ${actualBytes}.`);
    this.name = "TransferSourceChangedError";
  }
}

export interface TransferLiteralInput {
  readonly transferId: Uint8Array;
  readonly index: number;
  readonly expectedBytes: number;
  readonly source: AsyncIterable<Uint8Array>;
}

/** Streams bounded literal delta frames without buffering the whole input. */
export async function* transferLiteralDeltas(
  input: TransferLiteralInput,
): AsyncGenerator<RemoteAgentTransferFrame> {
  if (!Number.isSafeInteger(input.expectedBytes) || input.expectedBytes < 0) {
    throw new RangeError("expectedBytes must be a non-negative safe integer");
  }
  const hash = createHash("sha256");
  let actualBytes = 0;
  let sequence = 0;
  let batch: Array<{ readonly kind: "literal"; readonly literal: Uint8Array }> = [];
  let batchBytes = 0;
  const sendBatch = (last: boolean, digest: Uint8Array): RemoteAgentTransferFrame => ({
    type: "transferDelta",
    value: {
      transferId: input.transferId,
      index: input.index,
      seq: sequence++,
      ops: batch,
      last,
      fileSha256: digest,
      sourceChanged: false,
    },
  });

  for await (const chunk of input.source) {
    for (let offset = 0; offset < chunk.byteLength; ) {
      const size = Math.min(TRANSFER_LITERAL_MAX_BYTES, chunk.byteLength - offset);
      const literal = chunk.subarray(offset, offset + size);
      if (
        batch.length > 0 &&
        batchBytes + size + OP_OVERHEAD_BYTES > TRANSFER_DELTA_BATCH_MAX_BYTES
      ) {
        yield sendBatch(false, new Uint8Array());
        batch = [];
        batchBytes = 0;
      }
      if (batchBytes + size + OP_OVERHEAD_BYTES > TRANSFER_DELTA_BATCH_MAX_BYTES) {
        throw new RangeError("literal cannot fit in a transfer delta batch");
      }
      actualBytes += size;
      if (actualBytes > input.expectedBytes) {
        throw new TransferSourceChangedError(input.expectedBytes, actualBytes);
      }
      hash.update(literal);
      batch.push({ kind: "literal", literal });
      batchBytes += size + OP_OVERHEAD_BYTES;
      offset += size;
    }
  }
  if (actualBytes !== input.expectedBytes) {
    throw new TransferSourceChangedError(input.expectedBytes, actualBytes);
  }
  yield sendBatch(true, new Uint8Array(hash.digest()));
}
