import { describe, expect, it } from "vitest";
import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import { relayTransfer } from "./transferRelay.ts";

async function* frames(values: readonly RemoteAgentTransferFrame[]) {
  yield* values;
}

describe("transfer relay per-file events", () => {
  it("reports active file start, literal/copy progress, and settled status by index", async () => {
    const transferId = new Uint8Array(16).fill(0x33);
    const started: Array<{ index: number; path: string; resumeFrom: number }> = [];
    const progress: Array<{ index: number; literal: number; matched: number }> = [];
    const settled: Array<{ index: number; state: number; error: string }> = [];
    const senderFrames: RemoteAgentTransferFrame[] = [
      {
        type: "transferManifest",
        value: {
          transferId,
          seq: 0,
          entries: [
            {
              index: 2,
              relativePath: new TextEncoder().encode("docs/report.pdf"),
              kind: 1,
              size: 5,
              mode: 0o644,
              mtimeNs: 0n,
              linkTarget: new Uint8Array(),
              skip: 0,
            },
          ],
          last: true,
          manifestDigest: new Uint8Array(32),
        },
      },
      {
        type: "transferDelta",
        value: {
          transferId,
          index: 2,
          seq: 0,
          ops: [{ kind: "literal", literal: new Uint8Array(3) }],
          last: false,
          fileSha256: new Uint8Array(),
          sourceChanged: false,
        },
      },
      {
        type: "transferDelta",
        value: {
          transferId,
          index: 2,
          seq: 1,
          ops: [{ kind: "copy", copy: { block: 0, count: 1 } }],
          last: true,
          fileSha256: new Uint8Array(32),
          sourceChanged: false,
        },
      },
    ];
    const receiverFrames: RemoteAgentTransferFrame[] = [
      {
        type: "transferFileRequest",
        value: {
          transferId,
          index: 2,
          basis: 2,
          signatureBlocks: 1,
          blockSize: 2,
          resumeFrom: 1,
        },
      },
      {
        type: "transferFileResult",
        value: {
          transferId,
          index: 2,
          state: 1,
          errorCode: "",
          literalBytes: 3,
          matchedBytes: 2,
        },
      },
    ];
    await relayTransfer({
      transferId,
      sender: {
        incoming: frames(senderFrames),
        send: async (frame) => {
          expect(frame.type).not.toBe("transferFileResult");
        },
      },
      receiver: { incoming: frames(receiverFrames), send: async () => undefined },
      initialCreditBytes: 10,
      onFileStarted: (index, entry, resumeFrom) =>
        started.push({ index, path: Buffer.from(entry.relativePath).toString("utf8"), resumeFrom }),
      onFileProgress: (index, literal, matched) => progress.push({ index, literal, matched }),
      onFileSettled: (index, state, error) => settled.push({ index, state, error }),
    });
    expect(started).toEqual([{ index: 2, path: "docs/report.pdf", resumeFrom: 1 }]);
    expect(progress).toEqual([
      { index: 2, literal: 3, matched: 0 },
      { index: 2, literal: 0, matched: 2 },
    ]);
    expect(settled).toEqual([{ index: 2, state: 1, error: "" }]);
  });
});
