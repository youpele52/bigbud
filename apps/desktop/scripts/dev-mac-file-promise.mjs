// Dev-only: builds the macOS Finder file-promise addon that packaging otherwise stages
// (scripts/lib/desktop-artifact/macFilePromise.ts). Without it the dev app cannot drag a
// remote file to Finder, because main loads it from apps/desktop/native/macosFilePromise.node.
import { spawnSync } from "node:child_process";
import { readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { MAC_FILE_PROMISE_SOURCES } from "../native/macFilePromiseSources.mjs";

export const MAC_FILE_PROMISE_ADDON = "macosFilePromise.node";
const BUILD_SCRIPT = "buildMacFilePromise.mjs";
const SOURCES_MODULE = "macFilePromiseSources.mjs";
/** Everything the addon is compiled from; a newer one of these makes the built addon stale. */
export const MAC_FILE_PROMISE_INPUTS = [
  BUILD_SCRIPT,
  SOURCES_MODULE,
  ...MAC_FILE_PROMISE_SOURCES,
  "macosFilePromise.inApp.h",
  "macosFilePromise.dragImage.h",
  "macosFilePromise.delegate.h",
];

function modifiedAt(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Best-effort: drops staged addons that an interrupted earlier build left behind. */
function sweepStagedAddons(nativeDir, { list, remove }) {
  try {
    for (const name of list(nativeDir)) {
      if (!name.startsWith(`${MAC_FILE_PROMISE_ADDON}.`) || !name.endsWith(".tmp")) continue;
      try {
        remove(join(nativeDir, name));
      } catch {
        // Left for the next sweep.
      }
    }
  } catch {
    // Nothing to sweep.
  }
}

/** True when the addon is missing, or older than (or unreadable next to) any of its inputs. */
export function macFilePromiseAddonIsStale(nativeDir, { mtimeMs = modifiedAt } = {}) {
  const built = mtimeMs(join(nativeDir, MAC_FILE_PROMISE_ADDON));
  if (built === undefined) return true;
  return MAC_FILE_PROMISE_INPUTS.some((input) => {
    const changed = mtimeMs(join(nativeDir, input));
    return changed === undefined || changed > built;
  });
}

/**
 * Builds the addon when it is missing or stale. Never throws and never blocks dev startup:
 * on failure it warns and returns "failed", and the Finder drag stays unavailable unless a
 * previously built addon is still there.
 */
export function prepareDevMacFilePromise(
  desktopDir,
  {
    platform = process.platform,
    arch = process.arch,
    build = spawnSync,
    mtimeMs = modifiedAt,
    rename = renameSync,
    list = readdirSync,
    remove = (path) => rmSync(path, { force: true }),
    warn = console.error,
    pid = process.pid,
  } = {},
) {
  if (platform !== "darwin") return "skipped";
  const unavailable = (reason) => {
    warn(
      `[finder-drag] ${reason} Dragging remote files to Finder is unavailable in this dev app; "Save to" still works.`,
    );
    return "failed";
  };
  if (arch !== "arm64" && arch !== "x64")
    return unavailable(`Unsupported architecture ${arch} for the macOS file-promise addon.`);

  const nativeDir = join(desktopDir, "native");
  if (!macFilePromiseAddonIsStale(nativeDir, { mtimeMs })) return "fresh";

  const output = join(nativeDir, MAC_FILE_PROMISE_ADDON);
  // Build beside the target and rename, so a running dev app never sees a half-written addon
  // and a failed rebuild keeps the previous one.
  const staged = `${output}.${pid}.tmp`;
  const buildFailed = (detail) => {
    const reason = `Could not build the macOS file-promise addon${detail}.`;
    if (mtimeMs(output) === undefined) return unavailable(reason);
    warn(
      `[finder-drag] ${reason} Using the previously built addon, so dragging remote files to Finder may be out of date in this dev app.`,
    );
    return "failed";
  };
  sweepStagedAddons(nativeDir, { list, remove });
  try {
    // The build script takes the Node headers from next to its own interpreter, and this
    // launcher runs under Bun, so it must be run by `node` from PATH, as packaging does.
    const result = build("node", [join(nativeDir, BUILD_SCRIPT), staged, arch], {
      cwd: desktopDir,
      stdio: "inherit",
    });
    if (result.error || result.status !== 0) {
      remove(staged);
      const detail = result.error ? ` (${result.error.message})` : "";
      return buildFailed(detail);
    }
    rename(staged, output);
    return "built";
  } catch (error) {
    try {
      remove(staged);
    } catch {
      // Nothing to clean up.
    }
    const detail = error instanceof Error ? ` (${error.message})` : "";
    return buildFailed(detail);
  }
}
