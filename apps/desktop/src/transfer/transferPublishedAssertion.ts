import { createHmac, timingSafeEqual } from "node:crypto";
import type { TransferPublishedGrant } from "@bigbud/contracts/transfer/transfer.schema.ts";
import * as path from "node:path";

const DOMAIN = "bigbud-transfer-published-v1";
const MAX_HORIZON_MS = 30_000;
const MAX_NONCES = 4_096;
const consumedNonces = new Map<string, number>();

function lp(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function validGrant(value: unknown): value is TransferPublishedGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Record<string, unknown>;
  return (
    typeof grant.transferId === "string" &&
    /^[0-9a-f]{32}$/.test(grant.transferId) &&
    typeof grant.canonicalLocalPath === "string" &&
    grant.canonicalLocalPath.length > 0 &&
    grant.canonicalLocalPath.length <= 4096 &&
    !grant.canonicalLocalPath.includes("\u0000") &&
    typeof grant.destinationRoot === "string" &&
    grant.destinationRoot.length > 0 &&
    grant.destinationRoot.length <= 4096 &&
    !grant.destinationRoot.includes("\u0000") &&
    typeof grant.expiryUnixMs === "number" &&
    Number.isSafeInteger(grant.expiryUnixMs) &&
    typeof grant.nonce128 === "string" &&
    /^[0-9a-f]{32}$/.test(grant.nonce128) &&
    typeof grant.mac === "string" &&
    /^[0-9a-f]{64}$/.test(grant.mac)
  );
}

function macInput(grant: TransferPublishedGrant): Buffer {
  return Buffer.concat([
    lp(DOMAIN),
    lp(grant.transferId),
    lp(grant.canonicalLocalPath),
    lp(grant.destinationRoot),
    lp(String(grant.expiryUnixMs)),
    lp(grant.nonce128),
  ]);
}

/** Verifies, scope-binds, and consumes one server-issued published-output assertion. */
export function verifyAndConsumePublishedGrant(
  value: unknown,
  keyHex: string | null,
  expectedRoot: string,
  now = Date.now(),
): TransferPublishedGrant | null {
  for (const [nonce, expiry] of consumedNonces) if (expiry <= now) consumedNonces.delete(nonce);
  if (!keyHex || !/^[0-9a-f]{64}$/.test(keyHex) || !validGrant(value)) return null;
  const grant = value;
  if (
    grant.destinationRoot !== expectedRoot ||
    grant.expiryUnixMs <= now ||
    grant.expiryUnixMs > now + MAX_HORIZON_MS ||
    consumedNonces.has(grant.nonce128)
  )
    return null;
  const expectedMac = createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(macInput(grant))
    .digest();
  const suppliedMac = Buffer.from(grant.mac, "hex");
  if (!timingSafeEqual(expectedMac, suppliedMac)) return null;
  if (consumedNonces.size >= MAX_NONCES) return null;
  consumedNonces.set(grant.nonce128, grant.expiryUnixMs);
  return grant;
}

export function isPublishedPathWithinRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function clearPublishedGrantNonces(): void {
  consumedNonces.clear();
}
