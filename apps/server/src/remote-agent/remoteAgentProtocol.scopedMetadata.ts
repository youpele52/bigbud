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
  readonly hostIdentity: string;
  readonly accountIdentity: string;
  readonly scope: string;
}
export type ScopedMetadataFrame =
  | {
      readonly type: "scopedMetadataRequest";
      readonly value: Header & {
        readonly path: string;
        readonly measure?: { readonly rootIdentity: string; readonly leafIdentity: string };
      };
    }
  | {
      readonly type: "scopedMetadataResponse";
      readonly value: Header & {
        readonly platform: string;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly leaf: string;
        readonly leafIdentity: string;
        readonly absent: boolean;
        readonly measurement?: { readonly sizeBytes: number };
        readonly errorCode: string;
      };
    };

const common: TableSchema = [
  [1, "requestId", "string"],
  [2, "agentEpoch", "string"],
  [3, "hostIdentity", "string"],
  [4, "accountIdentity", "string"],
];
const frames: TableFrames<ScopedMetadataFrame["type"]> = [
  [
    190,
    "scopedMetadataRequest",
    [
      ...common,
      [5, "scope", "string"],
      [6, "path", "string"],
      [
        7,
        "measure",
        {
          optionalMessage: [
            [1, "rootIdentity", "string"],
            [2, "leafIdentity", "string"],
          ],
        },
      ],
    ],
  ],
  [
    191,
    "scopedMetadataResponse",
    [
      ...common,
      [5, "platform", "string"],
      [6, "scope", "string"],
      [7, "canonicalRoot", "string"],
      [8, "rootIdentity", "string"],
      [9, "leaf", "string"],
      [10, "leafIdentity", "string"],
      [11, "absent", "bool"],
      [12, "errorCode", "string"],
      [13, "measurement", { optionalMessage: [[1, "sizeBytes", "uint"]] }],
    ],
  ],
];
export function encodeScopedMetadataFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedMetadataFrame(
  field: number,
  bytes: Uint8Array,
): ScopedMetadataFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedMetadataFrame | undefined;
}
