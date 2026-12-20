import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";

/** E4b full-read frames shared with `crates/bigbud-protocol/tests/read_file_full.rs`. */
export const fullReadGoldenFrames: ReadonlyArray<readonly [string, RemoteAgentFrame]> = [
  [
    "scoped_publication_request",
    {
      type: "scopedPublicationRequest",
      value: {
        requestId: "publication",
        agentEpoch: "epoch",
        publicationId: "a".repeat(64),
        hostId: "host",
        accountId: "uid:1000",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        leaf: "file",
        revision: 2,
        taskRevision: 4,
        version: "b".repeat(64),
        size: 456,
        action: "publish",
        handle: "c".repeat(64),
        bindingDigest: "d".repeat(64),
        openRequestId: "open",
      },
    },
  ],
  [
    "scoped_publication_response",
    {
      type: "scopedPublicationResponse",
      value: {
        requestId: "publication",
        publicationId: "a".repeat(64),
        status: "confirmed",
        version: "b".repeat(64),
        size: 456,
      },
    },
  ],
  [
    "scoped_copy_open",
    {
      type: "scopedCopyOpenRequest",
      value: {
        requestId: "open",
        agentEpoch: "epoch",
        bindingDigest: "a".repeat(64),
        revision: 2,
        role: "read",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        leaf: "file",
        leafIdentity: "1:3:4",
        expectedVersion: "b".repeat(64),
        expectedSize: 1048576,
      },
    },
  ],
  [
    "scoped_copy_step",
    {
      type: "scopedCopyStepRequest",
      value: {
        requestId: "step",
        agentEpoch: "epoch",
        bindingDigest: "a".repeat(64),
        revision: 2,
        openRequestId: "open",
        handle: "b".repeat(64),
        action: "read",
        offset: 262144,
        limit: 262144,
        content: new Uint8Array(),
        digest: "c".repeat(64),
      },
    },
  ],
  [
    "scoped_copy_reply",
    {
      type: "scopedCopyResponse",
      value: {
        requestId: "step",
        bindingDigest: "a".repeat(64),
        handle: "b".repeat(64),
        version: "c".repeat(64),
        size: 1048576,
        offset: 262146,
        digest: "d".repeat(64),
        content: new Uint8Array([1, 2]),
        errorCode: "",
        closed: false,
        published: false,
      },
    },
  ],
  [
    "scoped_create_release",
    {
      type: "scopedCreateReleaseRequest",
      value: {
        requestId: "release",
        stageRequestId: "stage",
        agentEpoch: "epoch",
        bindingDigest: "a".repeat(64),
        revision: 2,
        sha256: "c".repeat(64),
        handle: "b".repeat(64),
      },
    },
  ],
  [
    "scoped_create_released",
    {
      type: "scopedCreateReleaseResponse",
      value: { requestId: "release", stageRequestId: "stage", released: true, errorCode: "" },
    },
  ],
  [
    "scoped_metadata_request",
    {
      type: "scopedMetadataRequest",
      value: {
        requestId: "probe",
        agentEpoch: "epoch",
        hostIdentity: "machine-v1:fixture",
        accountIdentity: "uid:1000",
        scope: "file",
        path: "/root/file",
      },
    },
  ],
  [
    "scoped_metadata_response",
    {
      type: "scopedMetadataResponse",
      value: {
        requestId: "probe",
        agentEpoch: "epoch",
        hostIdentity: "machine-v1:fixture",
        accountIdentity: "uid:1000",
        platform: "linux",
        scope: "file",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        leaf: "file",
        leafIdentity: "",
        absent: true,
        errorCode: "",
      },
    },
  ],
  [
    "scoped_list_bind",
    {
      type: "scopedListBindRequest",
      value: {
        requestId: "list",
        agentEpoch: "epoch",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        bindingDigest: "a".repeat(64),
        revision: 2,
        maxEntries: 256,
      },
    },
  ],
  [
    "scoped_list_consume",
    {
      type: "scopedListRequest",
      value: {
        requestId: "items",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        revision: 2,
      },
    },
  ],
  [
    "scoped_list_reply",
    {
      type: "scopedListResponse",
      value: {
        requestId: "items",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        entries: [{ name: "sample", kind: "file", identity: "1:3:4" }],
        truncated: true,
        errorCode: "",
      },
    },
  ],
  [
    "scoped_create_stage",
    {
      type: "scopedCreateStageRequest",
      value: {
        requestId: "stage",
        agentEpoch: "epoch",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        leaf: "proposal",
        bindingDigest: "a".repeat(64),
        revision: 2,
        content: new Uint8Array([1, 2]),
        sha256: "c".repeat(64),
      },
    },
  ],
  [
    "scoped_create_publish",
    {
      type: "scopedCreatePublishRequest",
      value: {
        requestId: "commit",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        revision: 2,
      },
    },
  ],
  [
    "scoped_create_reply",
    {
      type: "scopedCreateResponse",
      value: {
        requestId: "commit",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        sha256: "c".repeat(64),
        published: true,
        errorCode: "",
      },
    },
  ],
  [
    "scoped_bind",
    {
      type: "scopedReadBindRequest",
      value: {
        requestId: "bind",
        agentEpoch: "epoch",
        canonicalRoot: "/root",
        rootIdentity: "1:2:3",
        relativePath: "file",
        leafIdentity: "1:4:5",
        bindingDigest: "a".repeat(64),
        revision: 2,
        maxBytes: 524288,
      },
    },
  ],
  [
    "scoped_read",
    {
      type: "scopedReadRequest",
      value: {
        requestId: "read",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        revision: 2,
      },
    },
  ],
  [
    "scoped_reply",
    {
      type: "scopedReadResponse",
      value: {
        requestId: "read",
        handle: "b".repeat(64),
        bindingDigest: "a".repeat(64),
        content: new Uint8Array([1, 2]),
        sha256: "c".repeat(64),
        errorCode: "",
      },
    },
  ],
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
