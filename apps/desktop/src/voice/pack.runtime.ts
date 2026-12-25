import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, rename, rmdir, statfs, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  runtimeArchive,
  runtimeFiles,
  runtimeMemberDirectory,
  supportedVoiceRuntime,
} from "./pack.manifest";
import { directory as privateDir, downloadAsset, verifyAsset } from "./pack.storage";

import { downloadReserve } from "./storage";

const run = promisify(execFile);
const stage = ".runtime.installing";
const archiveNames = [
  runtimeArchive.name,
  `.${runtimeArchive.name}.${runtimeArchive.sha256}.partial`,
];
const libraryNames = runtimeFiles.map((file) => file.name);

async function checkedEntries(path: string, allowed: string[]) {
  const entries = await readdir(path, { withFileTypes: true });
  for (const entry of entries)
    if (
      !allowed.includes(entry.name) ||
      !entry.isFile() ||
      (await lstat(join(path, entry.name))).nlink !== 1
    )
      throw new Error("Unexpected runtime entry");
  return entries.map((entry) => entry.name);
}

export async function verifyRuntime(root: string) {
  if (!supportedVoiceRuntime) return false;
  const target = join(root, "runtime");
  if (!(await privateDir(root)) || !(await privateDir(target))) return false;
  return complete(target);
}

async function complete(target: string, signal?: AbortSignal) {
  if ((await checkedEntries(target, libraryNames)).length !== runtimeFiles.length) return false;
  for (const file of runtimeFiles)
    if (!(await verifyAsset(join(target, file.name), file, signal))) return false;
  return true;
}

async function clear(root: string, staging: boolean) {
  const path = join(root, staging ? stage : "runtime");
  if (!(await privateDir(root)) || !(await privateDir(path))) return;
  const files = await checkedEntries(
    path,
    staging ? [...libraryNames, ...archiveNames] : libraryNames,
  );
  for (const name of files) await unlink(join(path, name));
  await rmdir(path);
}

export async function removeRuntime(root: string) {
  if (!supportedVoiceRuntime) return;
  await clear(root, true);
  await clear(root, false);
}

// Reads one pinned library from another bigbud build's runtime and writes it
// only when its size and SHA-256 match. Nothing outside our own folder is loaded.
async function copyVerified(
  source: string,
  target: string,
  file: (typeof runtimeFiles)[number],
  signal: AbortSignal,
) {
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== file.bytes) return false;
    const data = Buffer.alloc(file.bytes);
    for (let offset = 0; offset < file.bytes; ) {
      const { bytesRead } = await handle.read(data, offset, file.bytes - offset, offset);
      if (!bytesRead) return false;
      offset += bytesRead;
    }
    if (createHash("sha256").update(data).digest("hex") !== file.sha256) return false;
    await writeFile(target, data, {
      flag: "wx",
      mode: process.platform === "win32" ? 0o600 : 0o500,
      signal,
    });
    return true;
  } finally {
    await handle.close();
  }
}

// A write that fails midway leaves a partial library that is not known to be
// ours, so every pinned name is cleared before the next source or download.
async function clearLibraries(staging: string) {
  for (const name of libraryNames)
    await unlink(join(staging, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
}

async function copyFromSibling(staging: string, sources: readonly string[], signal: AbortSignal) {
  for (const source of sources) {
    signal.throwIfAborted();
    try {
      let copied = true;
      for (const file of runtimeFiles) {
        copied = await copyVerified(
          join(source, file.name),
          join(staging, file.name),
          file,
          signal,
        );
        if (!copied) break;
      }
      if (copied && (await complete(staging, signal))) return true;
    } catch {
      /* Missing or unreadable sibling runtimes fall back to the next source. */
    }
    await clearLibraries(staging);
  }
  signal.throwIfAborted();
  return false;
}

export async function installRuntime(
  root: string,
  signal: AbortSignal,
  progress: (received: number) => void,
  siblings: readonly string[] = [],
) {
  signal.throwIfAborted();
  if (!supportedVoiceRuntime || !runtimeMemberDirectory)
    throw new Error("Unsupported voice runtime");
  await privateDir(root, true);
  if (await verifyRuntime(root)) return;
  const staging = join(root, stage);
  await privateDir(staging, true);
  const existing = await checkedEntries(staging, [...libraryNames, ...archiveNames]);
  if (existing.every((name) => libraryNames.includes(name)) && (await complete(staging, signal))) {
    progress(runtimeArchive.bytes);
    return activate(root, staging, signal);
  }
  signal.throwIfAborted();
  for (const name of existing) if (libraryNames.includes(name)) await unlink(join(staging, name));
  // A half-downloaded archive would be renamed into the runtime with the copy.
  const noArchive = existing.every((name) => libraryNames.includes(name));
  if (noArchive && (await copyFromSibling(staging, siblings, signal))) {
    progress(runtimeArchive.bytes);
    return activate(root, staging, signal);
  }
  await downloadAsset(staging, runtimeArchive, signal, progress);
  const disk = await statfs(staging);
  const required = runtimeFiles.reduce((sum, file) => sum + file.bytes, downloadReserve);
  if (disk.bavail * disk.bsize < required)
    throw new Error("Insufficient disk space for voice runtime");
  const archive = join(staging, runtimeArchive.name);
  // The pinned archive is never unpacked onto the filesystem. Only the two
  // specified regular-file payloads can be written, under names we control.
  const windows = process.platform === "win32";
  const systemRoot = process.env.SystemRoot;
  if (windows && (!systemRoot || !/^[a-z]:\\/i.test(systemRoot)))
    throw new Error("Missing Windows system directory");
  const tar = windows && systemRoot ? join(systemRoot, "System32", "tar.exe") : "/usr/bin/tar";
  for (const file of runtimeFiles) {
    const member = `${runtimeMemberDirectory}/${file.name}`;
    const { stdout } = await run(tar, ["-xOf", archive, member], {
      signal,
      env: windows ? { SystemRoot: systemRoot } : { LANG: "C", PATH: "/usr/bin:/bin" },
      encoding: "buffer",
      maxBuffer: file.bytes,
      timeout: 30000,
    });
    if (
      stdout.length !== file.bytes ||
      createHash("sha256").update(stdout).digest("hex") !== file.sha256
    )
      throw new Error("Invalid runtime");
    await writeFile(join(staging, file.name), stdout, {
      flag: "wx",
      mode: windows ? 0o600 : 0o500,
      signal,
    });
  }
  await unlink(archive);
  if (!(await complete(staging, signal))) throw new Error("Invalid staged runtime");
  await activate(root, staging, signal);
}

// Only a corrupt or incomplete installation is cleared. A fully verified stage
// survives an interruption here and can be activated offline on the next run.
async function activate(root: string, staging: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await clear(root, false);
  signal.throwIfAborted();
  await rename(staging, join(root, "runtime"));
}
