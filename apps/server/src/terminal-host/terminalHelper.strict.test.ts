import { realpath } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import { RemoteAgentPtyClient } from "../remote-agent/remoteAgentPtyClient.create.ts";
import { connectTerminalHelper } from "./terminalHelper.adapter.ts";

afterEach(() => {
  vi.restoreAllMocks();
});
async function fixture(createdPid = 7, attachedPid = 7, state = "running", gap = false) {
  const requests: string[] = [];
  const entry = {
    ptyId: "original",
    requestDigest: new Uint8Array(32),
    pid: 7,
    state: "running",
    nextSequence: 6,
    firstRetainedSequence: 1,
    launchStatus: "unconfirmed",
  };
  const connection = {
    handshake: async () => ({
      agentEpoch: "epoch",
      capabilities: [
        "terminal.workspace-bind",
        "terminal.pty",
        "terminal.pty-inventory",
        "terminal.pty-detach",
        "terminal.screen",
        "terminal.pty-input-reconcile",
      ].map((name) => ({ name, major: 1, minor: 0 })),
    }),
    onFrame: () => () => undefined,
    onFailure: () => () => undefined,
    request: async (frame: RemoteAgentFrame) => {
      requests.push(frame.type);
      switch (frame.type) {
        case "workspaceOpenRequest":
          return { type: "workspaceOpenResponse", value: { accepted: true, errorCode: "" } };
        case "ptyCreateRequest":
          return {
            type: "ptyCreateResponse",
            value: { ptyId: frame.value.ptyId, accepted: true, pid: createdPid },
          };
        case "ptyListRequest":
          return {
            type: "ptyListResponse",
            value: {
              requestId: frame.value.requestId,
              agentEpoch: "epoch",
              accepted: true,
              errorCode: "",
              snapshotId: "a".repeat(64),
              entries: [entry],
            },
          };
        case "ptyAttachRequest":
          return {
            type: "ptyAttachResponse",
            value: {
              ...entry,
              requestId: frame.value.requestId,
              ptyId: frame.value.ptyId,
              state,
              pid: attachedPid,
              replayGap: gap,
              firstRetainedSequence: gap ? 5 : 1,
            },
          };
        default:
          throw new Error(`Unexpected ${frame.type}`);
      }
    },
  } as unknown as RemoteAgentConnection;
  vi.spyOn(RemoteAgentConnection, "local").mockReturnValue(connection);
  const helper = await connectTerminalHelper("unused", await realpath(process.cwd()));
  return {
    helper,
    requests,
    receipt: {
      epoch: helper.epoch,
      workspaceHandle: helper.workspaceHandle,
      ptyId: entry.ptyId,
      pid: entry.pid,
      digest: "00".repeat(32),
    },
  };
}
it.each([
  [0, 0, "running"],
  [7, 8, "running"],
  [7, 7, "exited"],
] as const)(
  "withholds a receipt for create PID %i and attach PID %i (%s)",
  async (created, attached, state) => {
    const { helper } = await fixture(created, attached, state);
    await expect(helper.create()).rejects.toMatchObject({ code: "PTY_ATTACH_UNCONFIRMED" });
  },
);
it("does not return a receipt after initial output eviction", async () => {
  const { helper } = await fixture(7, 7, "running", true);
  await expect(helper.create()).rejects.toMatchObject({ code: "PTY_REPLAY_GAP" });
});
it("rejects eviction after a clean inventory without retrying a retained suffix", async () => {
  const { helper, receipt, requests } = await fixture(7, 7, "running", true);
  await expect(
    helper.attach(receipt, { output: 2, allocated: 1, acknowledged: 1 }),
  ).rejects.toMatchObject({ code: "PTY_REPLAY_GAP" });
  expect(requests).toEqual(["workspaceOpenRequest", "ptyListRequest", "ptyAttachRequest"]);
});
it("rejects invalid cursors and unresolved input before inventory", async () => {
  const { helper, receipt, requests } = await fixture();
  const clean = { output: 1, allocated: 1, acknowledged: 1 };
  for (const value of [
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await expect(helper.attach(receipt, { ...clean, output: value })).rejects.toThrow(
      /Unconfirmed/,
    );
    await expect(
      helper.attach(receipt, { ...clean, allocated: value, acknowledged: value }),
    ).rejects.toThrow(/Unconfirmed/);
  }
  await expect(helper.attach(receipt, { ...clean, allocated: 2 })).rejects.toThrow(/Unconfirmed/);
  expect(requests).toEqual(["workspaceOpenRequest"]);
});

// A create subscribes immediately. A fast prompt can be applied and ACKed before
// the creator gets its response, so sequence zero may already have expired.
it.each([1, 2])(
  "attaches after only contiguous pre-reply output (first frame %i)",
  async (sequence) => {
    let deliver: (frame: RemoteAgentFrame) => unknown;
    let ack = 0;
    let cursor = -1;
    const connection = {
      onFrame: (listener: typeof deliver) => {
        deliver = listener;
        return () => undefined;
      },
      onFailure: () => () => undefined,
      request: async (frame: RemoteAgentFrame) => {
        switch (frame.type) {
          case "ptyCreateRequest":
            deliver({
              type: "ptyOutput",
              value: { ptyId: "early", sequence, bytes: Buffer.from("$ ") },
            });
            return {
              type: "ptyCreateResponse",
              value: { accepted: true, ptyId: "early", pid: 42 },
            };
          case "ptyOutputAck":
            ack = frame.value.acknowledgedSequence;
            return { type: "ptyOutputAckResponse", value: { accepted: true } };
          case "ptyAttachRequest":
            cursor = frame.value.afterSequence;
            return {
              type: "ptyAttachResponse",
              value: {
                ptyId: "early",
                state: "running",
                pid: 42,
                nextSequence: 3,
                firstRetainedSequence: 2,
                replayGap: cursor < 1,
              },
            };
          default:
            throw new Error(frame.type);
        }
      },
    } as unknown as RemoteAgentConnection;
    const created = new RemoteAgentPtyClient(connection).create({
      ptyId: "early",
      workspaceHandle: "root",
      cwd: "",
      shell: "/bin/sh",
      cols: 80,
      rows: 24,
      strictAttach: true,
    });
    if (sequence === 1) {
      const pty = await created;
      pty.detach();
      expect(ack).toBe(1);
      expect(cursor).toBe(1);
    } else {
      await expect(created).rejects.toMatchObject({ code: "PTY_REPLAY_GAP" });
      expect(ack).toBe(0);
      expect(cursor).toBe(0);
    }
  },
);
