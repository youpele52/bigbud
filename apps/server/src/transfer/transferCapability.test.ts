import { describe, expect, it } from "vitest";

import type { TransferEndpoint } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { selectTransferRoute } from "./transferCapability.ts";

const local: TransferEndpoint = { kind: "local", path: "/tmp/source.txt" };
const remote: TransferEndpoint = {
  kind: "workspace",
  executionTargetId: "target-1",
  workspaceRoot: "/workspace",
  relativePath: "source.txt",
};

describe("transfer route selection", () => {
  it("prefers the capability-gated agent route", () => {
    expect(
      selectTransferRoute({
        sources: [local],
        destination: remote,
        placement: "tree",
        targetCapabilities: new Map([
          ["target-1", { transferDeltaVersion: 1, directSshAvailable: true }],
        ]),
      }),
    ).toEqual({ kind: "agent", executionTargetId: "target-1" });
  });

  it("falls back to Direct SSH only for tree placement", () => {
    const capabilities = new Map([["target-1", { directSshAvailable: true }]]);
    expect(
      selectTransferRoute({
        sources: [local],
        destination: remote,
        placement: "tree",
        targetCapabilities: capabilities,
      }),
    ).toEqual({ kind: "directSsh", executionTargetId: "target-1" });
    expect(
      selectTransferRoute({
        sources: [local],
        destination: remote,
        placement: "terminalStaging",
        targetCapabilities: capabilities,
      }),
    ).toEqual({ kind: "unsupported", executionTargetId: "target-1" });
  });

  it("refuses remote-to-remote and selects local copies only for tree placement", () => {
    expect(
      selectTransferRoute({
        sources: [remote],
        destination: { ...remote, executionTargetId: "target-2" },
        placement: "tree",
        targetCapabilities: new Map(),
      }),
    ).toEqual({ kind: "remoteToRemoteRefused" });
    expect(
      selectTransferRoute({
        sources: [local],
        destination: { kind: "local", path: "/tmp/dest" },
        placement: "tree",
        targetCapabilities: new Map(),
      }),
    ).toEqual({ kind: "local" });
  });
});
