import { createHmac, timingSafeEqual } from "node:crypto";
import type { TransferGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";

const DOMAIN = "bigbud-transfer-grant-v1";
const GRANT_TTL_MS = 10 * 60 * 1000;

export type TransferGrantExpectation = Pick<
  TransferGrant,
  "operation" | "direction" | "canonicalLocalPath" | "targetId"
>;

export class TransferGrantError extends Error {
  readonly _tag = "TransferGrantError";
}

/** Validates and consumes a desktop-main-issued, one-use grant. */
export function makeTransferGrantAuthority(keyHex: string | undefined, now = Date.now) {
  const key = keyHex && /^[0-9a-f]{64}$/.test(keyHex) ? Buffer.from(keyHex, "hex") : undefined;
  const consumed = new Map<string, number>();

  const verify = (
    grant: TransferGrant,
    expected: TransferGrantExpectation,
    currentTime: number,
  ): void => {
    if (!key) throw new TransferGrantError("Transfer authorization is unavailable.");
    if (
      !Number.isSafeInteger(grant.expiryUnixMs) ||
      grant.expiryUnixMs <= currentTime ||
      grant.expiryUnixMs > currentTime + GRANT_TTL_MS ||
      grant.operation !== expected.operation ||
      grant.direction !== expected.direction ||
      grant.canonicalLocalPath !== expected.canonicalLocalPath ||
      grant.targetId !== expected.targetId
    ) {
      throw new TransferGrantError("Transfer authorization is invalid or expired.");
    }
    const expectedMac = createHmac("sha256", key)
      .update(
        Buffer.concat(
          [
            DOMAIN,
            grant.operation,
            grant.direction,
            grant.canonicalLocalPath,
            grant.targetId,
            String(grant.expiryUnixMs),
            grant.nonce128,
          ].map(lengthPrefix),
        ),
      )
      .digest();
    const actualMac = Buffer.from(grant.mac, "hex");
    if (actualMac.length !== expectedMac.length || !timingSafeEqual(actualMac, expectedMac)) {
      throw new TransferGrantError("Transfer authorization is invalid or expired.");
    }
  };
  const verifyAndConsumeBatch = (
    entries: ReadonlyArray<{ grant: TransferGrant; expected: TransferGrantExpectation }>,
  ) => {
    if (!key) throw new TransferGrantError("Transfer authorization is unavailable.");
    const currentTime = now();
    for (const [nonce, expiry] of consumed) if (expiry <= currentTime) consumed.delete(nonce);
    const batchNonces = new Set<string>();
    for (const { grant, expected } of entries) {
      if (batchNonces.has(grant.nonce128) || consumed.has(grant.nonce128)) {
        throw new TransferGrantError("Transfer authorization is invalid or expired.");
      }
      verify(grant, expected, currentTime);
      batchNonces.add(grant.nonce128);
    }
    for (const { grant } of entries) consumed.set(grant.nonce128, grant.expiryUnixMs);
  };

  return {
    verifyAndConsume(grant: TransferGrant, expected: TransferGrantExpectation): void {
      verifyAndConsumeBatch([{ grant, expected }]);
    },
    verifyAndConsumeBatch,
    get consumedNonceCount() {
      return consumed.size;
    },
  };
}

function lengthPrefix(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > 0xffff_ffff) throw new TransferGrantError("Transfer grant field is too long.");
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([prefix, bytes]);
}
