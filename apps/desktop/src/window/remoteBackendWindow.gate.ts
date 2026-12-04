/**
 * Decision 2026-11-27: the Windows desktop app is not a remote backend client, so it offers no
 * remote backend window. Linux and macOS are unaffected.
 * Dependency-free so the sandboxed preload can import it.
 */
export function isRemoteBackendWindowOffered(platform: string): boolean {
  return platform !== "win32";
}
