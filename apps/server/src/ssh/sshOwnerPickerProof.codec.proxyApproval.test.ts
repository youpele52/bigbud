import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  readProxyApprovalOutcome,
  writeProxyApproval,
} from "./sshOwnerPickerProof.codec.proxyApproval.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const message = (write: (writer: WireWriter) => void) => {
  const writer = new WireWriter();
  write(writer);
  return writer.finish();
};

describe("proxy approval codec (U27 step 4 / U32)", () => {
  it("encodes the four owner-wide verbs as the protocol goldens do", () => {
    const encoded = (operation: Parameters<typeof writeProxyApproval>[1]) =>
      hex(message((writer) => writeProxyApproval(writer, operation)));
    expect(encoded({ kind: "inspectProxyCommand", targetId: "devbox" })).toBe(
      "c20c080a06646576626f78",
    );
    expect(encoded({ kind: "revokeProxyCommand", targetId: "devbox" })).toBe(
      "d20c080a06646576626f78",
    );
    expect(encoded({ kind: "listProxyApprovals" })).toBe("da0c00");
    expect(encoded({ kind: "approveProxyCommand", challenge: new Uint8Array(32).fill(0xa7) })).toBe(
      `ca0c220a20${"a7".repeat(32)}`,
    );
    expect(() => encoded({ kind: "inspectProxyCommand", targetId: "a b" })).toThrow();
    expect(() => encoded({ kind: "approveProxyCommand", challenge: new Uint8Array(3) })).toThrow();
  });

  it("decodes a pending command, a refused directive and the approval list", () => {
    const pending = message((writer) => {
      writer.fieldString(1, "devbox");
      writer.fieldUint(2, 3);
      writer.fieldUint(3, 2);
      writer.fieldString(4, "/usr/bin/test -e /tmp/on-vpn");
      writer.fieldString(5, "/usr/bin/test");
      writer.fieldBytes(6, new Uint8Array(32).fill(0x5c));
      writer.fieldBytes(7, new Uint8Array(32).fill(0xa7));
      writer.fieldUint(8, 300_000);
    });
    expect(readProxyApprovalOutcome(111, pending)).toMatchObject({
      kind: "proxyCommandApproval",
      value: {
        state: "changed",
        kind: "matchExec",
        executablePath: "/usr/bin/test",
        executableSha256: "5c".repeat(32),
      },
    });
    const refused = message((writer) => {
      writer.fieldString(1, "devbox");
      writer.fieldUint(2, 4);
      writer.fieldString(9, "KnownHostsCommand");
    });
    expect(readProxyApprovalOutcome(111, refused).value).toMatchObject({
      state: "directiveRefused",
      refusedDirective: "KnownHostsCommand",
    });
    // A pending answer without its challenge is a protocol error.
    const broken = message((writer) => {
      writer.fieldString(1, "devbox");
      writer.fieldUint(2, 2);
    });
    expect(() => readProxyApprovalOutcome(111, broken)).toThrow();
    const record = message((writer) => {
      writer.fieldString(1, "devbox");
      writer.fieldUint(2, 1);
      writer.fieldString(3, "/opt/tools/connect devbox 22");
      writer.fieldString(4, "/opt/tools/connect");
      writer.fieldBytes(5, new Uint8Array(32).fill(1));
    });
    const list = message((writer) => writer.fieldRepeatedMessage(1, record));
    expect(readProxyApprovalOutcome(112, list)).toMatchObject({
      kind: "proxyApprovals",
      value: [{ targetId: "devbox", kind: "proxyCommand", executableSha256: "01".repeat(32) }],
    });
  });
});
