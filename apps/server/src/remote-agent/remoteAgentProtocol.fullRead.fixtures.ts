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
  // E4d: a read by the raw bytes of a name that isn't UTF-8 ("caf\xE9.txt"); `path` is empty.
  [
    "read_file_request_name_bytes",
    {
      type: "readFileRequest",
      value: {
        requestId: "read-5",
        operationId: "full-read-2-0",
        requestDigest: new Uint8Array([7]),
        workspaceHandle: "workspace-1",
        path: "",
        offset: 0,
        maxBytes: 1_032_192,
        readLease: "lease-2",
        pathBytes: new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74]),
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
