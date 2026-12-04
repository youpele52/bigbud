import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { makeTransferGrantAuthority, TransferGrantError } from "./transferGrantAuthority.ts";

const key = "ab".repeat(32);
const expected = {
  operation: "upload" as const,
  direction: "upload" as const,
  canonicalLocalPath: "/tmp/é-file",
  targetId: "local",
};
const encode = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const makeGrant = (expiryUnixMs = 1_000_000) => {
  const fields = [
    "bigbud-transfer-grant-v1",
    expected.operation,
    expected.direction,
    expected.canonicalLocalPath,
    expected.targetId,
    String(expiryUnixMs),
    "cd".repeat(16),
  ];
  return {
    ...expected,
    expiryUnixMs,
    nonce128: "cd".repeat(16),
    mac: createHmac("sha256", Buffer.from(key, "hex"))
      .update(Buffer.concat(fields.map(encode)))
      .digest("hex"),
  };
};

describe("transfer grant authority", () => {
  it("validates the canonical UTF-8 length-prefixed HMAC and consumes nonce once", () => {
    const authority = makeTransferGrantAuthority(key, () => 500_000);
    const grant = makeGrant();
    expect(() => authority.verifyAndConsume(grant, expected)).not.toThrow();
    expect(() => authority.verifyAndConsume(grant, expected)).toThrow(TransferGrantError);
  });

  it("consumes multi-path grants atomically when one nonce is duplicated", () => {
    const authority = makeTransferGrantAuthority(key, () => 500_000);
    const grant = makeGrant();
    expect(() =>
      authority.verifyAndConsumeBatch([
        { grant, expected },
        { grant, expected },
      ]),
    ).toThrow(TransferGrantError);
    expect(authority.consumedNonceCount).toBe(0);
    expect(() => authority.verifyAndConsume(grant, expected)).not.toThrow();
  });

  it("rejects malformed key, wrong scope, expired and tampered grants", () => {
    expect(() =>
      makeTransferGrantAuthority(undefined).verifyAndConsume(makeGrant(), expected),
    ).toThrow(TransferGrantError);
    const authority = makeTransferGrantAuthority(key, () => 500_000);
    expect(() =>
      authority.verifyAndConsume(makeGrant(), { ...expected, canonicalLocalPath: "/other" }),
    ).toThrow(TransferGrantError);
    expect(() => authority.verifyAndConsume(makeGrant(499_999), expected)).toThrow(
      TransferGrantError,
    );
    const grant = makeGrant();
    expect(() => authority.verifyAndConsume({ ...grant, mac: "00".repeat(32) }, expected)).toThrow(
      TransferGrantError,
    );
  });
});
