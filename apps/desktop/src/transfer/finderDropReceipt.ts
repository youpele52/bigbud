import { createHmac, randomBytes } from "node:crypto";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";

const DOMAIN = "bigbud-finder-drop-delivery-v1";

function lengthPrefix(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const prefix = Buffer.allocUnsafe(4);
  prefix.writeUInt32BE(bytes.length);
  return Buffer.concat([prefix, bytes]);
}

function macInput(fields: Omit<FinderDropReceipt, "mac">): Buffer {
  return Buffer.concat([
    lengthPrefix(DOMAIN),
    lengthPrefix(fields.transferId),
    lengthPrefix(fields.publishedPath),
    lengthPrefix(fields.stageRoot),
    lengthPrefix(fields.destinationPath),
    lengthPrefix(fields.grantNonce128),
    lengthPrefix(String(fields.issuedAtUnixMs)),
    lengthPrefix(fields.nonce128),
  ]);
}

/** Main-process-only proof, emitted only after the native helper publishes the promised item. */
export function signFinderDropReceipt(input: {
  readonly keyHex: string;
  readonly transferId: string;
  readonly publishedPath: string;
  readonly stageRoot: string;
  readonly destinationPath: string;
  readonly grantNonce128: string;
  readonly now?: () => number;
}): FinderDropReceipt | null {
  if (
    !/^[0-9a-f]{64}$/.test(input.keyHex) ||
    !/^[0-9a-f]{32}$/.test(input.transferId) ||
    !/^[0-9a-f]{32}$/.test(input.grantNonce128) ||
    [input.publishedPath, input.stageRoot, input.destinationPath].some(
      (path) => path.length === 0 || path.length > 4096 || path.includes("\0"),
    )
  )
    return null;
  const fields = {
    transferId: input.transferId,
    publishedPath: input.publishedPath,
    stageRoot: input.stageRoot,
    destinationPath: input.destinationPath,
    grantNonce128: input.grantNonce128,
    issuedAtUnixMs: (input.now ?? Date.now)(),
    nonce128: randomBytes(16).toString("hex"),
  };
  const mac = createHmac("sha256", Buffer.from(input.keyHex, "hex"))
    .update(macInput(fields))
    .digest("hex");
  return { ...fields, mac };
}
