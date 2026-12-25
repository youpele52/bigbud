import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import type { VoicePackId } from "@bigbud/contracts/voice";
import { packFiles } from "./pack.manifest";
import { verifyAssetCached } from "./pack.verifyCache";
import { maxSiblingVoiceDirectories } from "./channelRoots";

export type PackLocations = Partial<Record<VoicePackId, string>>;

const maxUserFolders = 16;
// User folders come first, followed by one pack folder per other bigbud build.
const maxSourceFolders = maxUserFolders + maxSiblingVoiceDirectories;

// Only inspect exact, user-approved model folders, the other bigbud builds'
// pack folders, and their known children. Never search recursively, consume
// external runtimes, or expose paths to the renderer.
export async function discoverExternal(roots: readonly string[], managed: string, id: VoicePackId) {
  if (!roots.length) return;
  const managedPath = await realpath(managed).catch(() => resolve(managed));
  for (const root of roots.slice(0, maxSourceFolders)) {
    if (!isAbsolute(root) || /^(?:\\\\|\/\/)/.test(root) || root.includes("\0")) continue;
    for (const dir of [join(root, id), root]) {
      try {
        const info = await lstat(dir);
        if (!info.isDirectory()) continue;
        const path = await realpath(dir);
        if (
          path === parse(path).root ||
          path === homedir() ||
          path === managedPath ||
          path.startsWith(managedPath + sep) ||
          /^(?:\\\\|\/\/)/.test(path)
        )
          continue;
        let verified = true;
        for (const file of packFiles[id]) {
          if (!(await verifyAssetCached(join(path, file.name), file))) {
            verified = false;
            break;
          }
        }
        if (verified) return path;
      } catch {
        /* Missing, inaccessible and unsafe roots are not pack sources. */
      }
    }
  }
}
