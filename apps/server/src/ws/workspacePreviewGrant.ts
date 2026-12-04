import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Grants die on server restart. No filenames or long-lived client credentials in the grant.
const key = randomBytes(32);
const TTL_MS = 15 * 60_000;
type FileRef = {
  readonly executionTargetId: string;
  readonly cwd: string;
  readonly relativePath: string;
};

function signature(file: FileRef, expires: number) {
  return createHmac("sha256", key)
    .update(JSON.stringify([expires, file.executionTargetId, file.cwd, file.relativePath]))
    .digest("hex");
}

/** Issue only from the authenticated file-open RPC, never from a preview GET. */
export function issueWorkspacePreviewGrant(file: FileRef, now = Date.now()) {
  const expires = now + TTL_MS;
  return `${expires}.${signature(file, expires)}`;
}

export function permitsWorkspacePreview(file: FileRef, grant: string | null, now = Date.now()) {
  const match = /^(\d{13})\.([0-9a-f]{64})$/.exec(grant ?? "");
  if (!match) return false;
  const expires = Number(match[1]);
  return (
    expires > now &&
    timingSafeEqual(Buffer.from(match[2]!, "hex"), Buffer.from(signature(file, expires), "hex"))
  );
}
