import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
  type TableSchema,
} from "./remoteAgentProtocol.codec.table.ts";

interface Header {
  readonly requestId: string;
  readonly agentEpoch: string;
  readonly bindingDigest: string;
  readonly revision: number;
}
export type ScopedCopyFrame =
  | {
      readonly type: "scopedCopyOpenRequest";
      readonly value: Header & {
        readonly role: "read" | "create";
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly leaf: string;
        readonly leafIdentity: string;
        readonly expectedVersion: string;
        readonly expectedSize: number;
      };
    }
  | {
      readonly type: "scopedCopyStepRequest";
      readonly value: Header & {
        readonly openRequestId: string;
        readonly handle: string;
        readonly action: "read" | "write" | "attest" | "close" | "publish";
        readonly offset: number;
        readonly limit: number;
        readonly content: Uint8Array;
        readonly digest: string;
      };
    }
  | {
      readonly type: "scopedCopyResponse";
      readonly value: {
        readonly requestId: string;
        readonly bindingDigest: string;
        readonly handle: string;
        readonly version: string;
        readonly size: number;
        readonly offset: number;
        readonly digest: string;
        readonly content: Uint8Array;
        readonly published: boolean;
        readonly errorCode: string;
        readonly closed: boolean;
      };
    };

const common: TableSchema = [
  [1, "requestId", "string"],
  [2, "agentEpoch", "string"],
  [3, "bindingDigest", "string"],
  [4, "revision", "uint"],
];
const frames: TableFrames<ScopedCopyFrame["type"]> = [
  [
    194,
    "scopedCopyOpenRequest",
    [
      ...common,
      [5, "role", "string"],
      [6, "canonicalRoot", "string"],
      [7, "rootIdentity", "string"],
      [8, "leaf", "string"],
      [9, "leafIdentity", "string"],
      [10, "expectedVersion", "string"],
      [11, "expectedSize", "uint"],
    ],
  ],
  [
    195,
    "scopedCopyStepRequest",
    [
      ...common,
      [5, "openRequestId", "string"],
      [6, "handle", "string"],
      [7, "action", "string"],
      [8, "offset", "uint"],
      [9, "limit", "uint"],
      [10, "content", "bytes"],
      [11, "digest", "string"],
    ],
  ],
  [
    196,
    "scopedCopyResponse",
    [
      [1, "requestId", "string"],
      [2, "bindingDigest", "string"],
      [3, "handle", "string"],
      [4, "version", "string"],
      [5, "size", "uint"],
      [6, "offset", "uint"],
      [7, "digest", "string"],
      [8, "content", "bytes"],
      [9, "published", "bool"],
      [10, "errorCode", "string"],
      [11, "closed", "bool"],
    ],
  ],
];
export function encodeScopedCopyFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedCopyFrame(
  field: number,
  bytes: Uint8Array,
): ScopedCopyFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedCopyFrame | undefined;
}
