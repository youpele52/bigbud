import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";

/** E4c golden frames, shared with `crates/bigbud-protocol/tests/write_patch.rs`. */
export const WRITE_PATCH_GOLDEN_FRAMES: ReadonlyArray<readonly [string, RemoteAgentFrame]> = [
  [
    "write_patch_request_begin",
    {
      type: "writePatchRequest",
      value: {
        requestId: "patch-1",
        operationId: "save-1",
        workspaceHandle: "workspace-1",
        path: "notes.txt",
        step: 1,
        uploadId: "",
        baseSha256: "ab".repeat(32),
        baseSize: 12,
        resultSha256: "cd".repeat(32),
        resultSize: 18,
        edits: [{ offset: 6, deleteLength: 0, insertLength: 6 }],
        offset: 0,
        data: new Uint8Array(),
      },
    },
  ],
  [
    "write_patch_request_part",
    {
      type: "writePatchRequest",
      value: {
        requestId: "patch-2",
        operationId: "save-1",
        workspaceHandle: "workspace-1",
        path: "notes.txt",
        step: 2,
        uploadId: "0123456789abcdef".repeat(2),
        baseSha256: "",
        baseSize: 0,
        resultSha256: "",
        resultSize: 0,
        edits: [],
        offset: 1048576,
        data: new TextEncoder().encode("there "),
      },
    },
  ],
  [
    "write_patch_response_committed",
    {
      type: "writePatchResponse",
      value: {
        requestId: "patch-4",
        operationId: "save-1",
        uploadId: "0123456789abcdef".repeat(2),
        state: 4,
        received: 6,
        composed: 18,
        errorCode: "",
        errorMessage: "",
        currentSha256: "",
        resultSha256: "cd".repeat(32),
        inPlace: true,
      },
    },
  ],
  [
    "write_patch_response_conflict",
    {
      type: "writePatchResponse",
      value: {
        requestId: "patch-3",
        operationId: "save-1",
        uploadId: "0123456789abcdef".repeat(2),
        state: 0,
        received: 0,
        composed: 0,
        errorCode: "WRITE_CONFLICT",
        errorMessage: "workspace file changed since it was read",
        currentSha256: "ef".repeat(32),
        resultSha256: "",
        inPlace: false,
      },
    },
  ],
];
