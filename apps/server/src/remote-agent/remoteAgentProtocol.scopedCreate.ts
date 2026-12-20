import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
} from "./remoteAgentProtocol.codec.table.ts";

interface ScopedCreateBinding {
  readonly requestId: string;
  readonly bindingDigest: string;
  readonly revision: number;
}

export type ScopedCreateFrame =
  | {
      readonly type: "scopedCreateReleaseRequest";
      readonly value: ScopedCreateBinding & {
        readonly stageRequestId: string;
        readonly agentEpoch: string;
        readonly sha256: string;
        readonly handle: string;
      };
    }
  | {
      readonly type: "scopedCreateReleaseResponse";
      readonly value: {
        readonly requestId: string;
        readonly stageRequestId: string;
        readonly released: boolean;
        readonly errorCode: string;
      };
    }
  | {
      readonly type: "scopedCreateStageRequest";
      readonly value: ScopedCreateBinding & {
        readonly agentEpoch: string;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly leaf: string;
        readonly content: Uint8Array;
        readonly sha256: string;
      };
    }
  | {
      readonly type: "scopedCreatePublishRequest";
      readonly value: ScopedCreateBinding & { readonly handle: string };
    }
  | {
      readonly type: "scopedCreateResponse";
      readonly value: {
        readonly requestId: string;
        readonly handle: string;
        readonly bindingDigest: string;
        readonly sha256: string;
        readonly published: boolean;
        readonly errorCode: string;
      };
    };

const frames: TableFrames<ScopedCreateFrame["type"]> = [
  [
    192,
    "scopedCreateReleaseRequest",
    [
      [1, "requestId", "string"],
      [2, "stageRequestId", "string"],
      [3, "agentEpoch", "string"],
      [4, "bindingDigest", "string"],
      [5, "revision", "uint"],
      [6, "sha256", "string"],
      [7, "handle", "string"],
    ],
  ],
  [
    193,
    "scopedCreateReleaseResponse",
    [
      [1, "requestId", "string"],
      [2, "stageRequestId", "string"],
      [3, "released", "bool"],
      [4, "errorCode", "string"],
    ],
  ],
  [
    184,
    "scopedCreateStageRequest",
    [
      [1, "requestId", "string"],
      [2, "agentEpoch", "string"],
      [3, "canonicalRoot", "string"],
      [4, "rootIdentity", "string"],
      [5, "leaf", "string"],
      [6, "bindingDigest", "string"],
      [7, "revision", "uint"],
      [8, "content", "bytes"],
      [9, "sha256", "string"],
    ],
  ],
  [
    185,
    "scopedCreatePublishRequest",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [4, "revision", "uint"],
    ],
  ],
  [
    186,
    "scopedCreateResponse",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [4, "sha256", "string"],
      [5, "published", "bool"],
      [6, "errorCode", "string"],
    ],
  ],
];

export function encodeScopedCreateFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedCreateFrame(
  field: number,
  bytes: Uint8Array,
): ScopedCreateFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedCreateFrame | undefined;
}
