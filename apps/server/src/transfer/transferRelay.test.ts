import { describe, expect, it } from "vitest";

import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import { relayTransfer } from "./transferRelay.ts";

async function* frames(values: readonly RemoteAgentTransferFrame[]) {
  yield* values;
}

describe("transfer relay", () => {
  it("rewrites transfer routing, forwards both directions, and enforces literal credit", async () => {
    const oldId = new Uint8Array(16).fill(0x11);
    const newId = new Uint8Array(16).fill(0x22);
    const literal = new Uint8Array(1024).fill(0x5a);
    const senderFrames: RemoteAgentTransferFrame[] = [
      {
        type: "transferManifest",
        value: {
          transferId: oldId,
          seq: 0,
          entries: [],
          last: true,
          manifestDigest: new Uint8Array(32),
        },
      },
      {
        type: "transferDelta",
        value: {
          transferId: oldId,
          index: 0,
          seq: 0,
          ops: [{ kind: "literal", literal }],
          last: true,
          fileSha256: new Uint8Array(32),
          sourceChanged: false,
        },
      },
    ];
    const receiverFrames: RemoteAgentTransferFrame[] = [
      { type: "transferCredit", value: { transferId: oldId, bytes: 1024 } },
    ];
    const senderOutput: RemoteAgentTransferFrame[] = [];
    const receiverOutput: RemoteAgentTransferFrame[] = [];
    const summaries: Array<[number, number]> = [];
    const result = await relayTransfer({
      transferId: newId,
      sender: {
        incoming: frames(senderFrames),
        send: async (frame) => void senderOutput.push(frame),
      },
      receiver: {
        incoming: frames(receiverFrames),
        send: async (frame) => void receiverOutput.push(frame),
      },
      initialCreditBytes: 1024,
      onManifest: (files, bytes) => summaries.push([files, bytes]),
    });
    expect(result.framesForwarded).toBeGreaterThanOrEqual(2);
    expect(
      receiverOutput.every(
        (frame) => !("transferId" in frame.value) || frame.value.transferId === newId,
      ),
    ).toBe(true);
    expect(senderOutput).toHaveLength(1);
    expect(summaries).toEqual([[0, 0]]);
    expect(result.literalBytes).toBe(1024);
  });
});
