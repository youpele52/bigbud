import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

const MAX_BYTES = 100_000_000;

export function sameFile(
  left: Awaited<ReturnType<typeof lstat>>,
  right: Awaited<ReturnType<typeof lstat>>,
) {
  return left.dev === right.dev && left.ino === right.ino;
}

export async function secureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.())
    throw new Error("Invalid runtime directory");
  await chmod(path, 0o700);
}

export async function regularFile(path: string, expectedBytes: number) {
  const info = await lstat(path);
  return (
    info.isFile() &&
    !info.isSymbolicLink() &&
    info.uid === process.getuid?.() &&
    info.nlink === 1 &&
    info.size === expectedBytes &&
    info.size <= MAX_BYTES &&
    (info.mode & 0o111) !== 0 &&
    (info.mode & 0o222) === 0
  );
}

export async function recoverStaleLock(path: string) {
  const info = await lstat(path).catch(() => null);
  if (!info) return;
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid?.() ||
    info.nlink !== 1
  )
    return;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    () => null,
  );
  if (!handle) return;
  try {
    const opened = await handle.stat();
    if (!sameFile(info, opened) || opened.size > 128) return;
    const token = (await handle.readFile()).toString();
    const match = /^(\d+):[0-9a-f-]{36}$/.exec(token);
    if (!match) return;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid < 1) return;
    try {
      process.kill(pid, 0);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
    }
    const current = await lstat(path).catch(() => null);
    if (current && sameFile(opened, current)) await unlink(path);
  } finally {
    await handle.close();
  }
}

export async function removeLockIfOwned(
  path: string,
  owned: Awaited<ReturnType<typeof lstat>>,
  token: string,
) {
  const current = await lstat(path).catch(() => null);
  if (!current || !sameFile(owned, current)) return;
  const contents = await readFile(path).catch(() => Buffer.alloc(0));
  if (contents.toString() === token) await unlink(path).catch(() => undefined);
}

export async function repairableDirectory(path: string, executable: string) {
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.())
    return false;
  const names = await readdir(path).catch(() => []);
  if (names.length !== 1 || names[0] !== executable) return false;
  const file = await lstat(join(path, executable)).catch(() => null);
  return (
    !!file &&
    file.uid === process.getuid?.() &&
    (file.isSymbolicLink() || (file.isFile() && file.nlink === 1))
  );
}

export async function removeKnownDirectory(path: string, executable: string) {
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.())
    return;
  const names = await readdir(path).catch(() => []);
  if (names.length !== 1 || names[0] !== executable) return;
  const filePath = join(path, executable);
  const file = await lstat(filePath).catch(() => null);
  if (!file || file.uid !== process.getuid?.()) return;
  if (file.isSymbolicLink() || (file.isFile() && file.nlink === 1)) {
    await unlink(filePath).catch(() => undefined);
    await rmdir(path).catch(() => undefined);
  }
}
