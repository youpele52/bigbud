import { createHmac, randomBytes } from "node:crypto";
import type { TransferPublishedGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";

const DOMAIN = "bigbud-transfer-published-v1";
const ASSERTION_TTL_MS = 30_000;

export function createTransferPublishedGrant(input: {
  readonly keyHex: string | undefined;
  readonly transferId: string;
  readonly canonicalLocalPath: string;
  readonly destinationRoot: string;
  readonly now?: () => number;
}): TransferPublishedGrant {
  if (!input.keyHex || !/^[0-9a-f]{64}$/.test(input.keyHex)) {
    throw new Error("Transfer publication authorization is unavailable.");
  }
  const expiryUnixMs = (input.now ?? Date.now)() + ASSERTION_TTL_MS;
  const nonce128 = randomBytes(16).toString("hex");
  const fields = [
    DOMAIN,
    input.transferId,
    input.canonicalLocalPath,
    input.destinationRoot,
    String(expiryUnixMs),
    nonce128,
  ];
  const mac = createHmac("sha256", Buffer.from(input.keyHex, "hex"))
    .update(Buffer.concat(fields.map(lengthPrefix)))
    .digest("hex");
  return {
    transferId: input.transferId,
    canonicalLocalPath: input.canonicalLocalPath,
    destinationRoot: input.destinationRoot,
    expiryUnixMs,
    nonce128,
    mac,
  };
}

function lengthPrefix(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > 0xffff_ffff) throw new Error("Transfer assertion field is too long.");
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([prefix, bytes]);
}
