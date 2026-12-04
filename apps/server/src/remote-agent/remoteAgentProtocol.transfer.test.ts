import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import { encodeFramePayload } from "./remoteAgentProtocol.codec.encode.ts";
import { REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES } from "./remoteAgentProtocol.ts";
import type { RemoteAgentTransferFrame } from "./remoteAgentProtocol.transfer.ts";

const id = Uint8Array.from({ length: 16 }, (_, index) => index);
const hash = new Uint8Array(32).fill(0xab);
const summary = { manifestDigest: hash, filesPublished: 1, filesStaged: 2, verifiedBytes: 42 };
const fixtures: ReadonlyArray<RemoteAgentTransferFrame> = [
  {
    type: "transferOpenRequest",
    value: {
      requestId: "open-1",
      transferId: id,
      role: 2,
      workspaceHandle: "workspace-1",
      destination: new Uint8Array([47, 116]),
      sources: [new Uint8Array([97])],
      placement: 1,
      resume: true,
      limits: { maxEntries: 100, maxTotalBytes: 1024, creditBytes: 8 * 1024 * 1024 },
    },
  },
  {
    type: "transferOpenResponse",
    value: {
      requestId: "open-1",
      transferId: id,
      errorCode: "",
      errorMessage: "",
      resume: summary,
      stagingRoot: new Uint8Array([47, 116]),
    },
  },
  {
    type: "transferManifest",
    value: {
      transferId: id,
      seq: 0,
      entries: [
        {
          index: 0,
          relativePath: new Uint8Array([102]),
          kind: 1,
          size: 0,
          mode: 0o644,
          mtimeNs: 1_700_000_000_123_456_789n,
          linkTarget: new Uint8Array(),
          skip: 1,
        },
      ],
      last: true,
      manifestDigest: hash,
    },
  },
  {
    type: "transferFileRequest",
    value: { transferId: id, index: 0, basis: 1, signatureBlocks: 0, blockSize: 0, resumeFrom: 0 },
  },
  {
    type: "transferSignature",
    value: {
      transferId: id,
      index: 0,
      seq: 0,
      weak: [0, 0xffffffff],
      strong: new Uint8Array(32).fill(0xcd),
      last: true,
    },
  },
  {
    type: "transferDelta",
    value: {
      transferId: id,
      index: 0,
      seq: 0,
      ops: [
        { kind: "copy", copy: { block: 0, count: 1 } },
        { kind: "literal", literal: new Uint8Array([1, 2, 3]) },
      ],
      last: true,
      fileSha256: hash,
      sourceChanged: false,
    },
  },
  {
    type: "transferFileResult",
    value: { transferId: id, index: 0, state: 1, errorCode: "", literalBytes: 3, matchedBytes: 0 },
  },
  { type: "transferCredit", value: { transferId: id, bytes: 8 * 1024 * 1024 } },
  { type: "transferStatusRequest", value: { requestId: "status-1", transferId: id } },
  {
    type: "transferStatusResponse",
    value: {
      requestId: "status-1",
      transferId: id,
      state: 3,
      resume: summary,
      errorCode: "",
      errorMessage: "",
    },
  },
  { type: "transferControlRequest", value: { requestId: "control-1", transferId: id, action: 3 } },
  {
    type: "transferControlResponse",
    value: {
      requestId: "control-1",
      transferId: id,
      state: 4,
      published: [{ index: 0, relativePath: new Uint8Array([102]), renamed: false }],
      errorCode: "",
      errorMessage: "",
    },
  },
  { type: "transferSweepRequest", value: { olderThanSeconds: 0, keep: [id] } },
  { type: "transferSweepResponse", value: { removedStages: 1, removedBytes: 20, errorCode: "" } },
];

const emptyFrames: ReadonlyArray<RemoteAgentTransferFrame> = [
  {
    type: "transferOpenRequest",
    value: {
      requestId: "",
      transferId: new Uint8Array(),
      role: 0,
      workspaceHandle: "",
      destination: new Uint8Array(),
      sources: [],
      placement: 0,
      resume: false,
    },
  },
  {
    type: "transferOpenResponse",
    value: {
      requestId: "",
      transferId: new Uint8Array(),
      errorCode: "",
      errorMessage: "",
      stagingRoot: new Uint8Array(),
    },
  },
  {
    type: "transferManifest",
    value: {
      transferId: new Uint8Array(),
      seq: 0,
      entries: [],
      last: false,
      manifestDigest: new Uint8Array(),
    },
  },
  {
    type: "transferFileRequest",
    value: {
      transferId: new Uint8Array(),
      index: 0,
      basis: 0,
      signatureBlocks: 0,
      blockSize: 0,
      resumeFrom: 0,
    },
  },
  {
    type: "transferSignature",
    value: {
      transferId: new Uint8Array(),
      index: 0,
      seq: 0,
      weak: [],
      strong: new Uint8Array(),
      last: false,
    },
  },
  {
    type: "transferDelta",
    value: {
      transferId: new Uint8Array(),
      index: 0,
      seq: 0,
      ops: [],
      last: false,
      fileSha256: new Uint8Array(),
      sourceChanged: false,
    },
  },
  {
    type: "transferFileResult",
    value: {
      transferId: new Uint8Array(),
      index: 0,
      state: 0,
      errorCode: "",
      literalBytes: 0,
      matchedBytes: 0,
    },
  },
  { type: "transferCredit", value: { transferId: new Uint8Array(), bytes: 0 } },
  { type: "transferStatusRequest", value: { requestId: "", transferId: new Uint8Array() } },
  {
    type: "transferStatusResponse",
    value: {
      requestId: "",
      transferId: new Uint8Array(),
      state: 0,
      errorCode: "",
      errorMessage: "",
    },
  },
  {
    type: "transferControlRequest",
    value: { requestId: "", transferId: new Uint8Array(), action: 0 },
  },
  {
    type: "transferControlResponse",
    value: {
      requestId: "",
      transferId: new Uint8Array(),
      state: 0,
      published: [],
      errorCode: "",
      errorMessage: "",
    },
  },
  { type: "transferSweepRequest", value: { olderThanSeconds: 0, keep: [] } },
  { type: "transferSweepResponse", value: { removedStages: 0, removedBytes: 0, errorCode: "" } },
];

const populatedGoldenNames = [
  "transfer_open_request",
  "transfer_open_response",
  "transfer_manifest",
  "transfer_file_request",
  "transfer_signature",
  "transfer_delta",
  "transfer_file_result",
  "transfer_credit",
  "transfer_status_request",
  "transfer_status_response",
  "transfer_control_request",
  "transfer_control_response",
  "transfer_sweep_request",
  "transfer_sweep_response",
] as const;

const emptyGoldenNames = [
  "transfer_open_request",
  "transfer_open_response",
  "transfer_manifest",
  "transfer_file_request",
  "transfer_signature",
  "transfer_delta",
  "transfer_file_result",
  "transfer_credit",
  "transfer_status_request",
  "transfer_status_response",
  "transfer_control_request",
  "transfer_control_response",
  "transfer_sweep_request",
  "transfer_sweep_response",
] as const;

function goldenFrame(name: string): Uint8Array {
  const line = readFileSync(
    new URL("../../../../protocol/remote-agent/v1.golden.frames", import.meta.url),
    "utf8",
  )
    .split("\n")
    .find((entry) => entry.startsWith(`${name}=`));
  if (!line) throw new Error(`missing transfer golden ${name}`);
  const hex = line.slice(name.length + 1);
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

function largeTransferGolden(name: string, fillLength: number): Uint8Array {
  const head = goldenFrame(`${name}_head`);
  const fill = Uint8Array.from({ length: fillLength }, (_, index) => index % 251);
  const tail = goldenFrame(`${name}_tail`);
  const result = new Uint8Array(head.length + fill.length + tail.length);
  result.set(head);
  result.set(fill, head.length);
  result.set(tail, head.length + fill.length);
  return result;
}

describe("remote-agent transfer protocol", () => {
  it("matches the shared empty-message goldens for every allocated frame", () => {
    for (const [index, frame] of emptyFrames.entries()) {
      const name = emptyGoldenNames[index]!;
      const golden = goldenFrame(`${name}_empty`);
      expect(encodeDelimitedFrame(frame)).toEqual(golden);
      expect(decodeDelimitedFrame(golden)).toEqual(frame);
    }
  });
  it("matches the shared populated-message goldens for every allocated frame", () => {
    for (const [index, frame] of fixtures.entries()) {
      const golden = goldenFrame(populatedGoldenNames[index]!);
      expect(encodeDelimitedFrame(frame)).toEqual(golden);
      expect(decodeDelimitedFrame(golden)).toEqual(frame);
    }
  });

  it.each([
    [3, "transfer_open_locked_tree"],
    [4, "transfer_remove_existing_tree"],
  ] as const)("round trips negotiated tree role %i", (role, golden) => {
    const frame: RemoteAgentTransferFrame = {
      type: "transferOpenRequest",
      value: {
        requestId: "c",
        transferId: id,
        role,
        workspaceHandle: "w",
        destination: new TextEncoder().encode("d1"),
        sources: [],
        placement: 1,
        resume: false,
      },
    };
    expect(encodeDelimitedFrame(frame)).toEqual(goldenFrame(golden));
    expect(decodeDelimitedFrame(goldenFrame(golden))).toEqual(frame);
  });

  it("matches the shared maximum-size literal golden", () => {
    const frame: RemoteAgentTransferFrame = {
      type: "transferDelta",
      value: {
        transferId: id,
        index: 0,
        seq: 0,
        ops: [
          {
            kind: "literal",
            literal: Uint8Array.from({ length: 256 * 1024 }, (_, index) => index % 251),
          },
        ],
        last: true,
        fileSha256: new Uint8Array(32).fill(0xaa),
        sourceChanged: false,
      },
    };
    const golden = largeTransferGolden("transfer_delta_max_literal", 256 * 1024 - 12);
    expect(encodeDelimitedFrame(frame)).toEqual(golden);
    expect(decodeDelimitedFrame(golden)).toEqual(frame);
    expect(golden.length).toBeLessThan(REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES);
  });

  it("bounds literal ops before they can exceed the frame contract", () => {
    const oversized: RemoteAgentTransferFrame = {
      type: "transferDelta",
      value: {
        transferId: id,
        index: 0,
        seq: 0,
        ops: [{ kind: "literal", literal: new Uint8Array(256 * 1024 + 1) }],
        last: false,
        fileSha256: new Uint8Array(),
        sourceChanged: false,
      },
    };
    expect(() => encodeFramePayload(oversized)).toThrow("transfer literal exceeds 256 KiB");
  });
});
