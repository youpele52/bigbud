import { createSessionExchange } from "./sshOwnerClient.client.session.exchange.ts";
import { expect, it, vi } from "vitest";
import { decodeMessage, WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { build } from "../remote-agent/remoteAgentAdmission.fixtures.ts";
import {
  writeAgentControl,
  type AgentControlOperation,
} from "./sshOwnerClient.codec.agentControl.ts";
import { makeSshOwnerClientProductionAgentControlClient } from "./sshOwnerClient.client.productionAgentControl.ts";

const { runtime } = build(1, true);
function encode(operation: AgentControlOperation) {
  const writer = new WireWriter();
  writeAgentControl(writer, operation);
  return writer.finish();
}
function messages(bytes: Uint8Array) {
  const result = new Map<number, Uint8Array>();
  decodeMessage(bytes, (field, wire, reader) => {
    expect(wire).toBe(2);
    expect(result.has(field)).toBe(false);
    result.set(field, reader.bytesValue());
  });
  return result;
}

it("encodes only the terminal role under 143.4.1 and never the full or scoped recipe", async () => {
  const lease = Buffer.alloc(32, 0x26);
  const client = makeSshOwnerClientProductionAgentControlClient(async (operation) => {
    if (operation.kind !== "agentTerminalHelperLeaseOpen") throw new Error("wrong lease verb");
    const request = messages(encode(operation));
    expect([...request.keys()]).toEqual([143]);
    const fields = messages(request.get(143)!);
    expect([...fields.keys()]).toEqual([1, 4]);
    expect(Buffer.from(fields.get(1)!)).toEqual(lease);
    const terminal = messages(fields.get(4)!);
    expect([...terminal.keys()]).toEqual([1]);
    const legacy = messages(
      messages(encode({ kind: "agentProxyLeaseOpen", runtime, lease })).get(143)!,
    );
    expect(terminal.get(1)).toEqual(legacy.get(2));
    return { kind: "agentProxyLease", value: { phase: "closed", lease } };
  });
  await expect(client.openTerminalHelperLease(lease, runtime)).resolves.toEqual({
    phase: "closed",
    lease,
  });
  expect(() =>
    encode({
      kind: "agentTerminalHelperLeaseOpen",
      runtime: { ...runtime, origin: "legacy-external" },
      lease,
    }),
  ).toThrow();
  expect(() =>
    encode({ kind: "agentTerminalHelperLeaseOpen", runtime, lease: lease.subarray(1) }),
  ).toThrow();
});

it("refuses start before dispatch unless both helper capabilities were negotiated", async () => {
  const exchange = vi.fn();
  const capabilities = new Set<string>();
  const session = createSessionExchange({
    capabilities,
    pipe: { exchange } as never,
    sql: {} as never,
    ownerEpoch: new Uint8Array(32),
    states: new Map(),
    failClosed: vi.fn(),
  });
  const client = makeSshOwnerClientProductionAgentControlClient((operation) =>
    session.run({ targetId: "ssh:a", generation: new Uint8Array() }, operation),
  );
  for (const capability of ["terminal.helperLease", "terminal.helperStart"]) {
    capabilities.clear();
    capabilities.add(capability);
    await expect(
      client.openTerminalHelperLease(Buffer.alloc(32), runtime, true),
    ).rejects.toMatchObject({ code: "versionIncompatible" });
  }
  expect(exchange).not.toHaveBeenCalled();
});
