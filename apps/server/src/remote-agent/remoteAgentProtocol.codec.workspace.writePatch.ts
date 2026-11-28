import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import type { RemoteAgentWritePatchFrame } from "./remoteAgentProtocol.writePatch.ts";
import {
  decodeTableFrame,
  encodeTableFrame,
  type TableFrames,
} from "./remoteAgentProtocol.codec.table.ts";

type FrameType = RemoteAgentWritePatchFrame["type"];

/** Field tables mirror `WritePatchRequest`/`WritePatchResponse` in `workspace.proto`. */
const FRAMES: TableFrames<FrameType> = [
  [
    140,
    "writePatchRequest",
    [
      [1, "requestId", "string"],
      [2, "operationId", "string"],
      [3, "workspaceHandle", "string"],
      [4, "path", "string"],
      [5, "step", "uint"],
      [6, "uploadId", "string"],
      [7, "baseSha256", "string"],
      [8, "baseSize", "uint"],
      [9, "resultSha256", "string"],
      [10, "resultSize", "uint"],
      [
        11,
        "edits",
        {
          repeated: [
            [1, "offset", "uint"],
            [2, "deleteLength", "uint"],
            [3, "insertLength", "uint"],
          ],
        },
      ],
      [12, "offset", "uint"],
      [13, "data", "bytes"],
    ],
  ],
  [
    141,
    "writePatchResponse",
    [
      [1, "requestId", "string"],
      [2, "operationId", "string"],
      [3, "uploadId", "string"],
      [4, "state", "uint"],
      [5, "received", "uint"],
      [6, "composed", "uint"],
      [7, "errorCode", "string"],
      [8, "errorMessage", "string"],
      [9, "currentSha256", "string"],
      [10, "resultSha256", "string"],
      [11, "inPlace", "bool"],
    ],
  ],
];

export function encodeWritePatchFrame(
  frame: RemoteAgentFrame,
): { readonly field: number; readonly value: Uint8Array } | undefined {
  return encodeTableFrame(FRAMES, frame);
}

export function decodeWritePatchFrame(
  field: number,
  bytes: Uint8Array,
): RemoteAgentFrame | undefined {
  return decodeTableFrame(FRAMES, field, bytes) as RemoteAgentWritePatchFrame | undefined;
}
