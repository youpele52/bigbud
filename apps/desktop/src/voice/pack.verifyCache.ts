import { lstat, realpath } from "node:fs/promises";
import { verifyAsset } from "./pack.storage";

type Expected = Parameters<typeof verifyAsset>[1];

// Bounded retained state: the cache is cleared rather than grown past this.
const limit = 256;
const results = new Map<string, { identity: string; verified: boolean }>();

// Device, inode, size, modification and change time. Any difference re-hashes.
async function identity(path: string) {
  const info = await lstat(path, { bigint: true }).catch(() => null);
  if (!info?.isFile()) return null;
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

/**
 * `verifyAsset` for read-only sources such as another bigbud build's packs,
 * remembering each checksum result for this process so repeated refreshes do
 * not re-hash hundreds of megabytes. A result is reused only while the
 * canonical path and every identity field match the file that was hashed, and
 * it is stored only when the file did not change during verification.
 */
export async function verifyAssetCached(path: string, asset: Expected) {
  const canonical = await realpath(path).catch(() => null);
  const before = canonical ? await identity(path) : null;
  if (!canonical || !before) return verifyAsset(path, asset);
  const key = `${canonical}\0${asset.bytes}\0${asset.sha256}`;
  const cached = results.get(key);
  if (cached?.identity === before) return cached.verified;
  results.delete(key);
  const verified = await verifyAsset(path, asset);
  if ((await identity(path)) === before) {
    if (results.size >= limit) results.clear();
    results.set(key, { identity: before, verified });
  }
  return verified;
}
