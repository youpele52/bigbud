import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
} from "./remoteAgentProtocol.codec.table.ts";

interface ScopedReadBinding {
  readonly requestId: string;
  readonly bindingDigest: string;
  readonly revision: number;
}

export type ScopedReadFrame =
  | {
      readonly type: "scopedReadBindRequest";
      readonly value: ScopedReadBinding & {
        readonly agentEpoch: string;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly relativePath: string;
        readonly leafIdentity: string;
        readonly maxBytes: number;
      };
    }
  | {
      readonly type: "scopedReadRequest";
      readonly value: ScopedReadBinding & { readonly handle: string };
    }
  | {
      readonly type: "scopedReadResponse";
      readonly value: {
        readonly requestId: string;
        readonly handle: string;
        readonly bindingDigest: string;
        readonly content: Uint8Array;
        readonly sha256: string;
        readonly errorCode: string;
      };
    };

const frames: TableFrames<ScopedReadFrame["type"]> = [
  [
    181,
    "scopedReadBindRequest",
    [
      [1, "requestId", "string"],
      [2, "agentEpoch", "string"],
      [3, "canonicalRoot", "string"],
      [4, "rootIdentity", "string"],
      [5, "relativePath", "string"],
      [6, "leafIdentity", "string"],
      [7, "bindingDigest", "string"],
      [8, "revision", "uint"],
      [9, "maxBytes", "uint"],
    ],
  ],
  [
    182,
    "scopedReadRequest",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [4, "revision", "uint"],
    ],
  ],
  [
    183,
    "scopedReadResponse",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [4, "content", "bytes"],
      [5, "sha256", "string"],
      [6, "errorCode", "string"],
    ],
  ],
];

export function encodeScopedReadFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedReadFrame(
  field: number,
  bytes: Uint8Array,
): ScopedReadFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedReadFrame | undefined;
}
