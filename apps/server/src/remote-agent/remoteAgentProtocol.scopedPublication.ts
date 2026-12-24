import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
} from "./remoteAgentProtocol.codec.table.ts";

interface Publication {
  readonly requestId: string;
  readonly publicationId: string;
  readonly version: string;
  readonly size: number;
}
export type ScopedPublicationFrame =
  | {
      readonly type: "scopedPublicationRequest";
      readonly value: Publication & {
        readonly agentEpoch: string;
        readonly hostId: string;
        readonly accountId: string;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly leaf: string;
        readonly revision: number;
        readonly taskRevision: number;
        readonly action: "publish" | "status" | "retire";
        readonly handle: string;
        readonly bindingDigest: string;
        readonly openRequestId: string;
      };
    }
  | {
      readonly type: "scopedPublicationResponse";
      readonly value: Publication & {
        readonly status: "confirmed" | "unknown" | "denied" | "retired" | "capacity";
      };
    };

const frames: TableFrames<ScopedPublicationFrame["type"]> = [
  [
    197,
    "scopedPublicationRequest",
    [
      [1, "requestId", "string"],
      [2, "agentEpoch", "string"],
      [3, "publicationId", "string"],
      [4, "hostId", "string"],
      [5, "accountId", "string"],
      [6, "canonicalRoot", "string"],
      [7, "rootIdentity", "string"],
      [8, "leaf", "string"],
      [9, "revision", "uint"],
      [10, "taskRevision", "uint"],
      [11, "version", "string"],
      [12, "size", "uint"],
      [13, "action", "string"],
      [14, "handle", "string"],
      [15, "bindingDigest", "string"],
      [16, "openRequestId", "string"],
    ],
  ],
  [
    198,
    "scopedPublicationResponse",
    [
      [1, "requestId", "string"],
      [2, "publicationId", "string"],
      [3, "status", "string"],
      [4, "version", "string"],
      [5, "size", "uint"],
    ],
  ],
];
export function encodeScopedPublicationFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedPublicationFrame(
  field: number,
  bytes: Uint8Array,
): ScopedPublicationFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedPublicationFrame | undefined;
}
