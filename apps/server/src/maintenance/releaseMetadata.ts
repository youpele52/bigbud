const MAX_BYTES = 40_000;
/** The worker frame is 64 KB; escaping can grow a release document past it. */
const MAX_ENCODED_BYTES = 56_000;
const hosts = new Set([
  "formulae.brew.sh",
  "registry.npmjs.org",
  "downloads.claude.ai",
  "static.devin.ai",
  "api.meta.ai",
  "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
]);

/** The source could not be reached; trying again later may work. */
export class ReleaseSourceUnavailable extends Error {}

/** Fetches one public release document. The native worker has no network and validates it. */
export async function releaseMetadata(address: string): Promise<string | null> {
  const url = new URL(address);
  if (url.protocol !== "https:" || !hosts.has(url.hostname)) return null;
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(6000),
    credentials: "omit",
  }).catch(() => {
    throw new ReleaseSourceUnavailable();
  });
  if (response.status === 429 || response.status >= 500) throw new ReleaseSourceUnavailable();
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) return null;
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const text = Buffer.concat(parts).toString("utf8");
  return Buffer.byteLength(JSON.stringify(text)) > MAX_ENCODED_BYTES ? null : text;
}
