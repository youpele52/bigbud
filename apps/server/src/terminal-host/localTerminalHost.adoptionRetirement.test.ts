import { describe, expect, it, vi } from "vitest";

import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentRuntimeBinding } from "../remote-agent/remoteAgentConnectionPool.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import type { TerminalHostPane } from "../remote-agent/remoteAgentProtocol.terminalHost.ts";
import type {
  LocalTerminalHostAdoption,
  LocalTerminalHostAttachedGeneration,
} from "./localTerminalHost.adopt.ts";
import {
  makeLocalTerminalHostAdoptionGate,
  withoutUnretiredGenerations,
} from "./localTerminalHost.adoptionRetirement.ts";

const generation = (number: number) =>
  ({
    generation: { generation: number, name: `state-${number}` },
    binding: {
      connectionId: `state-${number}`,
      expectedEpoch: `epoch-${number}`,
      runtime: { buildDigest: "digest-1", generation: `state-${number}` },
    } as unknown as RemoteAgentRuntimeBinding,
    hello: {},
    capable: true,
  }) as unknown as LocalTerminalHostAttachedGeneration;

const pane = (id: string, kind: TerminalHostPane["kind"]): TerminalHostPane => ({
  ptyId: id,
  threadId: `thread-${id}`,
  paneId: `pane-${id}`,
  kind,
  ownerArtifactId: "1.0.0@digest-1",
  leaseId: id,
  canRetireSshSpawn: kind === "managed-ssh",
});

/** A host per epoch: its panes, retirement capability and whether it acknowledges retirement. */
function hosts(
  byEpoch: Record<
    string,
    { panes: TerminalHostPane[]; capability?: boolean; refuseRetire?: boolean }
  >,
) {
  const calls: string[] = [];
  const pool = {
    getBound: vi.fn(async (_target: string, binding: RemoteAgentRuntimeBinding) => {
      const epoch = binding.expectedEpoch!;
      const host = byEpoch[epoch]!;
      return {
        supportsCapability: () => host.capability ?? true,
        request: async (frame: RemoteAgentFrame) => {
          const value = frame.value as { requestId: string; leaseIds?: string[] };
          calls.push(`${epoch}:${frame.type}${value.leaseIds ? `:${value.leaseIds}` : ""}`);
          if (frame.type === "terminalHostInventoryRequest")
            return {
              type: "terminalHostInventoryResponse",
              value: {
                requestId: value.requestId,
                agentEpoch: epoch,
                agentVersion: "1.0.0",
                buildDigest: "digest-1",
                ownerArtifactId: "1.0.0@digest-1",
                panes: host.panes,
                truncated: false,
                sshSpawnRetirementAvailable: true,
                accepted: true,
                errorCode: "",
              },
            };
          const ok = !host.refuseRetire;
          return {
            type: "terminalHostRetireSshSpawnResponse",
            value: {
              requestId: value.requestId,
              agentEpoch: epoch,
              accepted: ok,
              retiredLeaseIds: ok ? value.leaseIds : [],
              sshSpawnRetired: ok,
              errorCode: ok ? "" : "refused",
              errorMessage: "",
            },
          };
        },
      } as unknown as RemoteAgentConnection;
    }),
  };
  return { calls, gate: makeLocalTerminalHostAdoptionGate({ pool }) };
}

describe("acknowledged retirement before adoption (finding 7)", () => {
  it("adopts a host only after retireSshSpawn confirmed every managed-SSH lease", async () => {
    const view = hosts({
      "epoch-1": {
        panes: [pane("l", "local"), pane("s1", "managed-ssh"), pane("s2", "managed-ssh")],
      },
    });
    expect([...(await view.gate([generation(1)]))]).toEqual([1]);
    expect(view.calls).toEqual([
      "epoch-1:terminalHostInventoryRequest",
      "epoch-1:terminalHostRetireSshSpawnRequest:s1,s2",
    ]);
  });

  it("adopts a host with only local panes after an inventory proves no SSH lease", async () => {
    const view = hosts({ "epoch-1": { panes: [pane("l", "local")] } });
    expect([...(await view.gate([generation(1)]))]).toEqual([1]);
    expect(view.calls).toEqual(["epoch-1:terminalHostInventoryRequest"]);
  });

  it("refuses adoption when retirement is refused or the host lacks the verbs", async () => {
    const view = hosts({
      "epoch-1": { panes: [pane("s", "managed-ssh")], refuseRetire: true },
      "epoch-2": { panes: [], capability: false },
    });
    expect([...(await view.gate([generation(1), generation(2)]))]).toEqual([]);
  });

  it("drops an unconfirmed generation from adoption and leaves a notice", () => {
    const [one, two] = [generation(1), generation(2)];
    const adoption: LocalTerminalHostAdoption = {
      admitted: two,
      attached: [one, two],
      notices: [],
      highestGeneration: 2,
      socketPathTooLong: false,
    };
    const gated = withoutUnretiredGenerations(adoption, new Set([1]));
    expect(gated.admitted).toBeUndefined();
    expect(gated.attached).toEqual([one]);
    expect(gated.notices).toEqual([
      { generation: 2, reason: "incompatible", firstTime: true, canClose: false },
    ]);
    expect(gated.highestGeneration).toBe(2);
    expect(withoutUnretiredGenerations(adoption, new Set([1, 2]))).toBe(adoption);
  });
});
