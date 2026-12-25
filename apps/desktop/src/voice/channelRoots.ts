import { dirname, join, resolve } from "node:path";
import { desktopReleaseIdentityForChannel } from "@bigbud/shared/desktopReleaseIdentity";
import { RELEASE_TRACKS } from "@bigbud/shared/releaseChannel";

// Every userData directory name a bigbud build may use: release channels,
// local development and the legacy names stable and development migrated from.
const CHANNEL_DIRECTORY_NAMES = [
  ...RELEASE_TRACKS.map((track) => desktopReleaseIdentityForChannel(track).userDataDirName),
  "bigbud-dev",
  "T3 Code (Alpha)",
  "T3 Code (Dev)",
];

/** Upper bound on `siblingVoiceDirectories` results, for callers that cap sources. */
export const maxSiblingVoiceDirectories = CHANNEL_DIRECTORY_NAMES.length;

/**
 * Voice directories of the other bigbud builds next to this one, so models
 * downloaded by dev, stable or a prerelease are found by all of them.
 * Callers must treat these as read-only and verify every file they use.
 */
export function siblingVoiceDirectories(userData: string): string[] {
  const own = resolve(userData);
  const parent = dirname(own);
  return CHANNEL_DIRECTORY_NAMES.map((name) => join(parent, name))
    .filter((path) => path !== own)
    .map((path) => join(path, "voice"));
}
