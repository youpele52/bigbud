export type OhMyPiFrame = Record<string, unknown> & { type: string };
export const physicalLimit = 1024 * 1024;
export const logicalLimit = 64 * physicalLimit;
// The v2 encoder uses 256 KiB segments; cap metadata work independently of line size.
const chunkLimit = 256 * 1024;

function parse(bytes: Buffer): OhMyPiFrame {
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!value || typeof value !== "object" || !("type" in value) || typeof value.type !== "string") {
    throw new Error("Invalid OMP frame");
  }
  return value as OhMyPiFrame;
}

export class OhMyPiDecoder {
  private readonly line = Buffer.allocUnsafe(physicalLimit);
  private used = 0;
  private sequence:
    | { id: string; next: number; count: number; bytes: Buffer; offset: number }
    | undefined;
  private maxLine = physicalLimit;
  private maxBytes = 0;
  negotiated = false;

  negotiate(ready: OhMyPiFrame) {
    const { supportedProtocolVersions, maxFrameBytes, maxReassembledFrameBytes } = ready;
    if (
      ready.protocolVersion !== 1 ||
      !Array.isArray(supportedProtocolVersions) ||
      !supportedProtocolVersions.includes(2) ||
      typeof maxFrameBytes !== "number" ||
      !Number.isSafeInteger(maxFrameBytes) ||
      maxFrameBytes <= 0 ||
      typeof maxReassembledFrameBytes !== "number" ||
      !Number.isSafeInteger(maxReassembledFrameBytes) ||
      maxReassembledFrameBytes < maxFrameBytes
    ) {
      throw new Error("OMP requires RPC v2 with advertised frame limits");
    }
    this.maxLine = Math.min(physicalLimit, maxFrameBytes);
    this.maxBytes = Math.min(logicalLimit, maxReassembledFrameBytes);
    return this.maxBytes;
  }

  push(input: Buffer, emit: (frame: OhMyPiFrame) => void) {
    let start = 0;
    while (start < input.length) {
      const end = input.indexOf(10, start);
      const stop = end < 0 ? input.length : end;
      if (this.used + stop - start >= this.maxLine) throw new Error("Oversized OMP frame");
      this.used += input.copy(this.line, this.used, start, stop);
      if (end < 0) return;
      const frame = parse(this.line.subarray(0, this.used));
      this.used = 0;
      start = end + 1;
      if (frame.type === "rpc_chunk") {
        if (!this.negotiated) throw new Error("Unnegotiated OMP chunks");
        const complete = this.chunk(frame);
        if (complete) emit(complete);
      } else {
        if (this.sequence) throw new Error("Interleaved OMP chunks");
        emit(frame);
      }
    }
  }

  finish() {
    if (this.used || this.sequence) throw new Error("Incomplete OMP stream");
  }

  private chunk({ chunkId, index, count, byteLength, data }: OhMyPiFrame) {
    if (
      typeof chunkId !== "string" ||
      !chunkId ||
      chunkId.length > 128 ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 2 ||
      count > logicalLimit / chunkLimit ||
      typeof byteLength !== "number" ||
      byteLength < this.maxLine ||
      byteLength > count * chunkLimit ||
      !Number.isSafeInteger(byteLength) ||
      byteLength > this.maxBytes ||
      count > byteLength ||
      index !== (this.sequence?.next ?? 0) ||
      typeof data !== "string" ||
      !data
    )
      throw new Error("Invalid OMP chunk");
    const part = Buffer.from(data, "base64");
    if (part.length > chunkLimit || part.toString("base64") !== data)
      throw new Error("Invalid OMP base64");
    const seq = (this.sequence ??= {
      id: chunkId,
      next: 0,
      count,
      bytes: Buffer.allocUnsafe(byteLength),
      offset: 0,
    });
    if (
      seq.id !== chunkId ||
      seq.count !== count ||
      seq.bytes.length !== byteLength ||
      part.length + seq.offset > byteLength
    )
      throw new Error("Mismatched OMP chunks");
    seq.offset += part.copy(seq.bytes, seq.offset);
    if (++seq.next !== count) return;
    if (seq.offset !== byteLength) throw new Error("Short OMP chunk sequence");
    this.sequence = undefined;
    const frame = parse(seq.bytes);
    if (frame.type === "rpc_chunk") throw new Error("Nested OMP chunks");
    return frame;
  }
}
