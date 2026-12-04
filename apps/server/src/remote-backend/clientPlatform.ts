/**
 * Remote backend clients are not supported on Windows (decision 2026-11-27): a Windows local
 * backend neither deploys nor relays a remote backend. Linux and macOS clients are unaffected.
 * Handlers take the platform as an injectable value so the refusal is testable everywhere.
 */
export function isRemoteBackendClientPlatformSupported(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== "win32";
}
