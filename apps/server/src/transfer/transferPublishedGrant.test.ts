import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTransferPublishedGrant } from "./transferPublishedGrant.ts";

const lp = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

describe("transfer published grant", () => {
  it("signs the distinct domain and exact output/root fields with a short expiry", () => {
    const input = {
      keyHex: "ab".repeat(32),
      transferId: "cd".repeat(16),
      canonicalLocalPath: "/tmp/Downloads/a.txt",
      destinationRoot: "/tmp/Downloads",
      now: () => 1_000,
    };
    const grant = createTransferPublishedGrant(input);
    const message = [
      "bigbud-transfer-published-v1",
      input.transferId,
      input.canonicalLocalPath,
      input.destinationRoot,
      String(grant.expiryUnixMs),
      grant.nonce128,
    ];
    const mac = createHmac("sha256", Buffer.from(input.keyHex, "hex"))
      .update(Buffer.concat(message.map(lp)))
      .digest("hex");
    expect(grant.mac).toBe(mac);
    expect(grant.expiryUnixMs).toBe(31_000);
    expect(grant.nonce128).toMatch(/^[0-9a-f]{32}$/);
    expect(() => createTransferPublishedGrant({ ...input, keyHex: undefined })).toThrow();
  });
});
