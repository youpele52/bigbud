import { expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { readTrust, writeTrustOperation } from "./sshOwnerPickerProof.codec.trust.ts";

const challenge = new Uint8Array(32).fill(7);

function trust(fields: { leg?: number; legs?: number; host?: string; verified?: boolean }) {
  const writer = new WireWriter();
  writer.fieldUint(1, fields.verified ? 1 : 2);
  if (!fields.verified) writer.fieldBytes(2, challenge);
  writer.fieldString(3, "ssh-ed25519");
  writer.fieldString(4, "SHA256:fixture");
  if (fields.leg !== undefined) writer.fieldUint(5, fields.leg);
  if (fields.legs !== undefined) writer.fieldUint(6, fields.legs);
  if (fields.host !== undefined) writer.fieldString(7, fields.host);
  return readTrust(writer.finish());
}

it("decodes a route leg with its position and label (U27)", () => {
  expect(trust({ leg: 2, legs: 3, host: "[inner.example.test]:2222" })).toEqual({
    state: "approvalRequired",
    challenge,
    keyType: "ssh-ed25519",
    fingerprint: "SHA256:fixture",
    jumpLeg: 2,
    jumpLegs: 3,
    jumpHost: "[inner.example.test]:2222",
  });
  expect(trust({ verified: true })).toEqual({
    state: "verified",
    keyType: "ssh-ed25519",
    fingerprint: "SHA256:fixture",
  });
});

it.each([
  { leg: 4, legs: 3, host: "h" },
  { legs: 3, host: "h" },
  { leg: 1, legs: 3 },
  { leg: 1, legs: 1, host: "h" },
  { leg: 1, legs: 6, host: "h" },
  { leg: 1, host: "h" },
])("rejects an inconsistent route reply %o", (fields) => {
  expect(() => trust(fields)).toThrow();
});

it("encodes an optional jump leg on inspect and approve", () => {
  const encode = (operation: Parameters<typeof writeTrustOperation>[2]) => {
    const writer = new WireWriter();
    writeTrustOperation(writer, new WireWriter(), operation);
    return Buffer.from(writer.finish()).toString("hex");
  };
  expect(encode({ kind: "inspectTrust" })).toBe("5200");
  expect(encode({ kind: "inspectTrust", jumpLeg: 2 })).toBe("52020802");
  expect(
    encode({ kind: "approveTrust", challenge: Uint8Array.of(0, 0xfe, 0xff), jumpLeg: 2 }),
  ).toBe("5a070a0300feff1002");
  expect(() => encode({ kind: "inspectTrust", jumpLeg: 6 })).toThrow();
});
