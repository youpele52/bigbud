import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
} from "./remoteAgentProtocol.codec.table.ts";

interface ScopedListBinding {
  readonly requestId: string;
  readonly bindingDigest: string;
  readonly revision: number;
}

export type ScopedListFrame =
  | {
      readonly type: "scopedListBindRequest";
      readonly value: ScopedListBinding & {
        readonly agentEpoch: string;
        readonly canonicalRoot: string;
        readonly rootIdentity: string;
        readonly maxEntries: number;
      };
    }
  | {
      readonly type: "scopedListRequest";
      readonly value: ScopedListBinding & { readonly handle: string };
    }
  | {
      readonly type: "scopedListResponse";
      readonly value: {
        readonly requestId: string;
        readonly handle: string;
        readonly bindingDigest: string;
        readonly entries: ReadonlyArray<{
          readonly name: string;
          readonly kind: "file" | "directory";
          readonly identity: string;
        }>;
        readonly truncated: boolean;
        readonly errorCode: string;
      };
    };

const frames: TableFrames<ScopedListFrame["type"]> = [
  [
    187,
    "scopedListBindRequest",
    [
      [1, "requestId", "string"],
      [2, "agentEpoch", "string"],
      [3, "canonicalRoot", "string"],
      [4, "rootIdentity", "string"],
      [5, "bindingDigest", "string"],
      [6, "revision", "uint"],
      [7, "maxEntries", "uint"],
    ],
  ],
  [
    188,
    "scopedListRequest",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [4, "revision", "uint"],
    ],
  ],
  [
    189,
    "scopedListResponse",
    [
      [1, "requestId", "string"],
      [2, "handle", "string"],
      [3, "bindingDigest", "string"],
      [
        4,
        "entries",
        {
          repeated: [
            [1, "name", "string"],
            [2, "kind", "string"],
            [3, "identity", "string"],
          ],
        },
      ],
      [5, "truncated", "bool"],
      [6, "errorCode", "string"],
    ],
  ],
];

export function encodeScopedListFrame(frame: RemoteAgentFrame) {
  return encodeTableFrame(frames, frame);
}
export function decodeScopedListFrame(
  field: number,
  bytes: Uint8Array,
): ScopedListFrame | undefined {
  return decodeTableFrame(frames, field, bytes) as ScopedListFrame | undefined;
}
