import { createHmac, timingSafeEqual } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import * as Path from "node:path";
import type { FinderDropReceipt } from "@bigbud/contracts/transfer/finderDrop.schema.ts";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";

const DOMAIN = "bigbud-finder-drop-delivery-v1";
const MAX_RECEIPT_AGE_MS = 5 * 60_000;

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

function hasValidMac(receipt: FinderDropReceipt, keyHex: string, now: number): boolean {
  if (
    !/^[0-9a-f]{64}$/.test(keyHex) ||
    !/^[0-9a-f]{64}$/.test(receipt.mac) ||
    receipt.issuedAtUnixMs > now + 30_000 ||
    receipt.issuedAtUnixMs < now - MAX_RECEIPT_AGE_MS
  )
    return false;
  const { mac, ...fields } = receipt;
  const expected = createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(macInput(fields))
    .digest();
  return timingSafeEqual(expected, Buffer.from(mac, "hex"));
}

/** Confirms a native receipt against the completed, journaled Finder-stage publication. */
export async function verifyFinderDropReceipt(input: {
  readonly receipt: FinderDropReceipt;
  readonly keyHex: string | undefined;
  readonly snapshot: TransferSnapshot;
  readonly execution: {
    readonly direction: "upload" | "download";
    readonly kind: string;
    readonly sourceTargetId: string | null;
    readonly destinationRoot: string | null;
    readonly destinationRelative: string | null;
  };
  readonly now?: number;
}): Promise<boolean> {
  const { receipt, snapshot, execution } = input;
  const now = input.now ?? Date.now();
  if (
    !input.keyHex ||
    !hasValidMac(receipt, input.keyHex, now) ||
    receipt.transferId !== snapshot.transferId ||
    !Path.isAbsolute(receipt.publishedPath) ||
    !Path.isAbsolute(receipt.stageRoot) ||
    !Path.isAbsolute(receipt.destinationPath) ||
    execution.direction !== "download" ||
    !(execution.kind === "directSsh" || execution.kind === "agent") ||
    !execution.sourceTargetId ||
    !["done", "doneWithWarnings"].includes(snapshot.state) ||
    receipt.publishedPath === receipt.destinationPath ||
    Path.dirname(receipt.publishedPath) !== receipt.stageRoot ||
    !(
      (receipt.stageRoot === execution.destinationRoot &&
        snapshot.published.some((item) => item.destinationPath === receipt.publishedPath)) ||
      (Path.dirname(receipt.destinationPath) === execution.destinationRoot &&
        execution.destinationRelative === "." &&
        snapshot.published.some((item) => item.destinationPath === receipt.destinationPath))
    )
  )
    return false;
  try {
    const [stat, canonical] = await Promise.all([
      lstat(receipt.destinationPath),
      realpath(receipt.destinationPath),
    ]);
    const published = snapshot.published.find(
      (item) =>
        item.destinationPath === receipt.publishedPath ||
        item.destinationPath === receipt.destinationPath,
    );
    return Boolean(
      published &&
      canonical === receipt.destinationPath &&
      !stat.isSymbolicLink() &&
      (published.kind === "directory" ? stat.isDirectory() : stat.isFile()),
    );
  } catch {
    return false;
  }
}
