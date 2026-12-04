import { RemoteAgentProtocolDecodeError, type RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import type { RemoteAgentTransferFrame, TransferOp } from "./remoteAgentProtocol.transfer.ts";
import { decodeMessage, requireWireType, WireWriter } from "./remoteAgentProtocol.codec.wire.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
  type TableSchema,
} from "./remoteAgentProtocol.codec.table.ts";

const limits: TableSchema = [
  [1, "maxEntries", "uint"],
  [2, "maxTotalBytes", "uint"],
  [3, "creditBytes", "uint"],
];
const resume: TableSchema = [
  [1, "manifestDigest", "bytes"],
  [2, "filesPublished", "uint"],
  [3, "filesStaged", "uint"],
  [4, "verifiedBytes", "uint"],
];
const entry: TableSchema = [
  [1, "index", "uint"],
  [2, "relativePath", "bytes"],
  [3, "kind", "uint"],
  [4, "size", "uint"],
  [5, "mode", "uint"],
  [6, "mtimeNs", "int64"],
  [7, "linkTarget", "bytes"],
  [8, "skip", "uint"],
];

const TRANSFER_LITERAL_MAX_BYTES = 256 * 1024;

function validateTransferFrame(frame: RemoteAgentTransferFrame): void {
  if (frame.type === "transferDelta") {
    for (const op of frame.value.ops) {
      if (op.kind === "literal" && op.literal.length > TRANSFER_LITERAL_MAX_BYTES) {
        throw new RangeError("transfer literal exceeds 256 KiB");
      }
    }
  }
  if (
    frame.type === "transferSignature" &&
    frame.value.strong.length !== frame.value.weak.length * 16
  ) {
    throw new RangeError("transfer signature strong hashes must contain 16 bytes per block");
  }
}

const frames: TableFrames<RemoteAgentTransferFrame["type"]> = [
  [
    150,
    "transferOpenRequest",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
      [3, "role", "uint"],
      [4, "workspaceHandle", "string"],
      [5, "destination", "bytes"],
      [6, "sources", "byteArrays"],
      [7, "placement", "uint"],
      [8, "resume", "bool"],
      [9, "limits", { optionalMessage: limits }],
    ],
  ],
  [
    151,
    "transferOpenResponse",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
      [3, "errorCode", "string"],
      [4, "errorMessage", "string"],
      [5, "resume", { optionalMessage: resume }],
      [6, "stagingRoot", "bytes"],
    ],
  ],
  [
    152,
    "transferManifest",
    [
      [1, "transferId", "bytes"],
      [2, "seq", "uint"],
      [3, "entries", { repeated: entry }],
      [4, "last", "bool"],
      [5, "manifestDigest", "bytes"],
    ],
  ],
  [
    153,
    "transferFileRequest",
    [
      [1, "transferId", "bytes"],
      [2, "index", "uint"],
      [3, "basis", "uint"],
      [4, "signatureBlocks", "uint"],
      [5, "blockSize", "uint"],
      [6, "resumeFrom", "uint"],
    ],
  ],
  [
    154,
    "transferSignature",
    [
      [1, "transferId", "bytes"],
      [2, "index", "uint"],
      [3, "seq", "uint"],
      [4, "weak", "packedFixed32"],
      [5, "strong", "bytes"],
      [6, "last", "bool"],
    ],
  ],
  [
    156,
    "transferFileResult",
    [
      [1, "transferId", "bytes"],
      [2, "index", "uint"],
      [3, "state", "uint"],
      [4, "errorCode", "string"],
      [5, "literalBytes", "uint"],
      [6, "matchedBytes", "uint"],
    ],
  ],
  [
    157,
    "transferCredit",
    [
      [1, "transferId", "bytes"],
      [2, "bytes", "uint"],
    ],
  ],
  [
    158,
    "transferStatusRequest",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
    ],
  ],
  [
    159,
    "transferStatusResponse",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
      [3, "state", "uint"],
      [4, "resume", { optionalMessage: resume }],
      [5, "errorCode", "string"],
      [6, "errorMessage", "string"],
    ],
  ],
  [
    160,
    "transferControlRequest",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
      [3, "action", "uint"],
    ],
  ],
  [
    161,
    "transferControlResponse",
    [
      [1, "requestId", "string"],
      [2, "transferId", "bytes"],
      [3, "state", "uint"],
      [
        4,
        "published",
        {
          repeated: [
            [1, "index", "uint"],
            [2, "relativePath", "bytes"],
            [3, "renamed", "bool"],
          ],
        },
      ],
      [5, "errorCode", "string"],
      [6, "errorMessage", "string"],
    ],
  ],
  [
    162,
    "transferSweepRequest",
    [
      [1, "olderThanSeconds", "uint"],
      [2, "keep", "byteArrays"],
    ],
  ],
  [
    163,
    "transferSweepResponse",
    [
      [1, "removedStages", "uint"],
      [2, "removedBytes", "uint"],
      [3, "errorCode", "string"],
    ],
  ],
];

function encodeCopy(value: { readonly block: number; readonly count: number }): Uint8Array {
  const writer = new WireWriter();
  writer.fieldUint(1, value.block);
  writer.fieldUint(2, value.count);
  return writer.finish();
}

function encodeOp(op: TransferOp): Uint8Array {
  const writer = new WireWriter();
  if (op.kind === "copy") writer.fieldRepeatedMessage(1, encodeCopy(op.copy));
  else writer.fieldRepeatedBytes(3, op.literal);
  return writer.finish();
}

function encodeDelta(
  frame: Extract<RemoteAgentTransferFrame, { type: "transferDelta" }>,
): Uint8Array {
  const writer = new WireWriter();
  const value = frame.value;
  writer.fieldBytes(1, value.transferId);
  writer.fieldUint(2, value.index);
  writer.fieldUint(3, value.seq);
  for (const op of value.ops) writer.fieldRepeatedMessage(4, encodeOp(op));
  writer.fieldBool(5, value.last);
  writer.fieldBytes(6, value.fileSha256);
  writer.fieldBool(7, value.sourceChanged);
  return writer.finish();
}

export function encodeTransferFrame(
  frame: RemoteAgentFrame,
): { readonly field: number; readonly value: Uint8Array } | undefined {
  if (!frame.type.startsWith("transfer")) return undefined;
  validateTransferFrame(frame as RemoteAgentTransferFrame);
  if (frame.type === "transferDelta") return { field: 155, value: encodeDelta(frame) };
  return encodeTableFrame(frames, frame);
}

function decodeCopy(bytes: Uint8Array): { readonly block: number; readonly count: number } {
  const value = { block: 0, count: 0 };
  decodeMessage(bytes, (field, wireType, reader) => {
    if (field === 1) {
      requireWireType(wireType, 0);
      value.block = reader.uint();
    } else if (field === 2) {
      requireWireType(wireType, 0);
      value.count = reader.uint();
    } else reader.skip(wireType);
  });
  return value;
}

function decodeOp(bytes: Uint8Array): TransferOp {
  let value: TransferOp | undefined;
  decodeMessage(bytes, (field, wireType, reader) => {
    if (field === 1) {
      requireWireType(wireType, 2);
      if (value)
        throw new RemoteAgentProtocolDecodeError("transfer op must contain exactly one variant");
      value = { kind: "copy", copy: decodeCopy(reader.bytesValue()) };
    } else if (field === 3) {
      requireWireType(wireType, 2);
      if (value)
        throw new RemoteAgentProtocolDecodeError("transfer op must contain exactly one variant");
      value = { kind: "literal", literal: reader.bytesValue() };
    } else reader.skip(wireType);
  });
  if (!value) throw new RemoteAgentProtocolDecodeError("transfer op is missing its variant");
  return value;
}

function decodeDelta(
  bytes: Uint8Array,
): Extract<RemoteAgentTransferFrame, { type: "transferDelta" }> {
  const value: {
    transferId: Uint8Array;
    index: number;
    seq: number;
    ops: TransferOp[];
    last: boolean;
    fileSha256: Uint8Array;
    sourceChanged: boolean;
  } = {
    transferId: new Uint8Array(),
    index: 0,
    seq: 0,
    ops: [],
    last: false,
    fileSha256: new Uint8Array(),
    sourceChanged: false,
  };
  decodeMessage(bytes, (field, wireType, reader) => {
    if (field === 1) {
      requireWireType(wireType, 2);
      value.transferId = reader.bytesValue();
    } else if (field === 2) {
      requireWireType(wireType, 0);
      value.index = reader.uint();
    } else if (field === 3) {
      requireWireType(wireType, 0);
      value.seq = reader.uint();
    } else if (field === 4) {
      requireWireType(wireType, 2);
      value.ops.push(decodeOp(reader.bytesValue()));
    } else if (field === 5) {
      requireWireType(wireType, 0);
      value.last = reader.uint() !== 0;
    } else if (field === 6) {
      requireWireType(wireType, 2);
      value.fileSha256 = reader.bytesValue();
    } else if (field === 7) {
      requireWireType(wireType, 0);
      value.sourceChanged = reader.uint() !== 0;
    } else reader.skip(wireType);
  });
  return { type: "transferDelta", value };
}

export function decodeTransferFrame(
  field: number,
  bytes: Uint8Array,
): RemoteAgentTransferFrame | undefined {
  const decoded =
    field === 155
      ? decodeDelta(bytes)
      : (decodeTableFrame(frames, field, bytes) as RemoteAgentTransferFrame | undefined);
  if (!decoded) return undefined;
  try {
    validateTransferFrame(decoded);
  } catch (error) {
    throw new RemoteAgentProtocolDecodeError(
      error instanceof Error ? error.message : "invalid transfer frame",
    );
  }
  return decoded;
}
