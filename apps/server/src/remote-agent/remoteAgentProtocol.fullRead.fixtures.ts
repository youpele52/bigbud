import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";

/** E4b full-read frames shared with `crates/bigbud-protocol/tests/read_file_full.rs`. */
export const fullReadGoldenFrames: ReadonlyArray<readonly [string, RemoteAgentFrame]> = [
  [
    "read_file_request_full_read",
    {
      type: "readFileRequest",
      value: {
        requestId: "read-2",
        operationId: "full-read-1-1032192",
        requestDigest: new Uint8Array([7]),
        workspaceHandle: "workspace-1",
        path: "logs/big.txt",
        offset: 1_032_192,
        maxBytes: 1_032_192,
        readLease: "lease-1",
      },
    },
  ],
  [
    "read_file_request_release_lease",
    {
      type: "readFileRequest",
      value: {
        requestId: "read-4",
        operationId: "full-read-1-release",
        requestDigest: new Uint8Array([7]),
        workspaceHandle: "workspace-1",
        path: "logs/big.txt",
        offset: 1,
        maxBytes: 0,
        readLease: "lease-1",
        releaseLease: true,
      },
    },
  ],
  [
    "read_file_response_full_read_part",
    {
      type: "readFileResponse",
      value: {
        requestId: "read-1",
        operationId: "full-read-1-0",
        terminal: true,
        bytes: new Uint8Array([0x68, 0x69]),
        totalBytes: 1_032_196,
        truncated: true,
        errorCode: "",
        errorMessage: "",
        fileWritable: false,
        folderWritable: true,
        modifiedUnixMs: 1_764_288_000_123,
      },
    },
  ],
  [
    "read_file_response_full_read_final",
    {
      type: "readFileResponse",
      value: {
        requestId: "read-2",
        operationId: "full-read-1-1032192",
        terminal: true,
        bytes: new Uint8Array([0x21, 0x0a]),
        totalBytes: 1_032_196,
        truncated: false,
        errorCode: "",
        errorMessage: "",
        modifiedUnixMs: 1_764_288_000_123,
        sha256: "ab".repeat(32),
      },
    },
  ],
  [
    "read_file_response_file_changed",
    {
      type: "readFileResponse",
      value: {
        requestId: "read-3",
        operationId: "full-read-1-1032192",
        terminal: true,
        bytes: new Uint8Array(),
        totalBytes: 0,
        truncated: false,
        errorCode: "FILE_CHANGED",
        errorMessage: "workspace file changed while it was being read",
      },
    },
  ],
];
