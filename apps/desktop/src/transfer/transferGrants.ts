import { createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { TransferGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";

const GRANT_DOMAIN = "bigbud-transfer-grant-v1";
const GRANT_TTL_MS = 10 * 60 * 1000;
const MAX_PATH_LENGTH = 32_768;

function lengthPrefix(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function canonicalMacInput(fields: Omit<TransferGrant, "mac">): Buffer {
  return Buffer.concat([
    lengthPrefix(GRANT_DOMAIN),
    lengthPrefix(fields.operation),
    lengthPrefix(fields.direction),
    lengthPrefix(fields.canonicalLocalPath),
    lengthPrefix(fields.targetId),
    lengthPrefix(String(fields.expiryUnixMs)),
    lengthPrefix(fields.nonce128),
  ]);
}

export function mintTransferGrant(
  keyHex: string,
  input: Pick<TransferGrant, "operation" | "direction" | "canonicalLocalPath" | "targetId">,
  now = Date.now(),
): TransferGrant | null {
  if (!/^[0-9a-f]{64}$/.test(keyHex) || !input.targetId || input.targetId.length > 512) return null;
  const fields = {
    ...input,
    expiryUnixMs: now + GRANT_TTL_MS,
    nonce128: randomBytes(16).toString("hex"),
  };
  const mac = createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(canonicalMacInput(fields))
    .digest("hex");
  return { ...fields, mac };
}

/** Resolve renderer-selected sources in main; accept only existing ordinary files/directories. */
export async function canonicalizeTransferDirectory(rawPath: unknown): Promise<string | null> {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH)
    return null;
  try {
    const selected = await fs.lstat(rawPath);
    if (selected.isSymbolicLink() || !selected.isDirectory()) return null;
    const canonical = await fs.realpath(rawPath);
    const stat = await fs.lstat(canonical);
    return stat.isDirectory() && !stat.isSymbolicLink() ? canonical : null;
  } catch {
    return null;
  }
}

export async function canonicalizeTransferSource(rawPath: unknown): Promise<string | null> {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH)
    return null;
  try {
    const selected = await fs.lstat(rawPath);
    if (selected.isSymbolicLink()) return null;
    const canonical = await fs.realpath(rawPath);
    const stat = await fs.lstat(canonical);
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) return null;
    if (path.basename(canonical) === "" || canonical.includes("\0")) return null;
    return canonical;
  } catch {
    return null;
  }
}
