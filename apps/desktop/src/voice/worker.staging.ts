import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync, type Stats } from "node:fs";
import { lstat, opendir, readdir, rmdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { packFiles } from "./pack.manifest";

const workerName = /^\.tts-worker-([1-9]\d{0,9})-[a-f0-9]{32}$/;
const childName = /^\.child-([1-9]\d{0,9})$/;
const scratchName = /^bigbud-tts-[a-f0-9]{32}$/;
const payloads = new Set([
  ...Object.values(packFiles).flatMap((files) => files.map((file) => file.name)),
  "libonnxruntime.dylib",
  "libsherpa-onnx-c-api.dylib",
  "libonnxruntime.so",
  "libsherpa-onnx-c-api.so",
]);

function privateDirectory(info: Stats) {
  return (
    info.isDirectory() &&
    (process.platform === "win32" || (info.uid === process.getuid?.() && (info.mode & 0o077) === 0))
  );
}

function gone(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// Never recursively delete an arbitrary tree. Only Rust's private nonce directories
// and known regular files are disposable; preserve unknown or linked entries.
async function cleanup(root: string, name: string, orphan: boolean) {
  const path = join(root, name);
  if (!privateDirectory(await lstat(root)) || !privateDirectory(await lstat(path))) return;
  const entries = await readdir(path);
  const markers = entries.filter((entry) => childName.test(entry));
  if (markers.length > 1) return;
  const marker = markers[0];
  if (marker) {
    const info = await lstat(join(path, marker));
    if (!info.isFile() || info.nlink !== 1 || info.size !== 0) return;
    if (orphan && !gone(Number(childName.exec(marker)?.[1]))) return;
  } else if (orphan && entries.length) return;
  for (const entry of entries) {
    if (entry === marker) continue;
    if (!scratchName.test(entry)) return;
    const directory = join(path, entry);
    if (!privateDirectory(await lstat(directory))) return;
    for (const file of await readdir(directory)) {
      if (!payloads.has(file)) return;
      const target = join(directory, file);
      const info = await lstat(target);
      if (!info.isFile() || info.nlink !== 1) return;
      await unlink(target);
    }
    await rmdir(directory);
  }
  if (marker) await unlink(join(path, marker));
  await rmdir(path);
}

export async function recoverVoiceStages(root: string) {
  if (!isAbsolute(root) || !privateDirectory(await lstat(root))) return;
  for await (const entry of await opendir(root)) {
    const match = workerName.exec(entry.name);
    if (match && entry.isDirectory() && gone(Number(match[1])))
      await cleanup(root, entry.name, true).catch(() => undefined);
  }
}

export function createVoiceStage(root: string) {
  if (!isAbsolute(root)) return;
  try {
    try {
      mkdirSync(root, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return;
    }
    if (!privateDirectory(lstatSync(root))) return;
    const name = `.tts-worker-${process.pid}-${randomBytes(16).toString("hex")}`;
    const path = join(root, name);
    mkdirSync(path, { mode: 0o700 });
    return {
      path,
      record(pid: number | undefined) {
        // Record before hello. If this fails only confirmed close can reclaim
        // nonempty staging; recovery must never guess whether a child is alive.
        if (!pid) return;
        try {
          writeFileSync(join(path, `.child-${pid}`), "", { flag: "wx", mode: 0o600 });
        } catch {
          /* System speech must remain available. */
        }
      },
      close() {
        return cleanup(root, name, false).catch(() => undefined);
      },
    };
  } catch {
    return undefined;
  }
}
