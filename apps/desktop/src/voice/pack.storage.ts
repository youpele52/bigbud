import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { transferPartial, kittenLexiconUrl as lexicon } from "./download";
import { packFiles, runtimeArchive } from "./pack.manifest";

type PackId = keyof typeof packFiles;
type Asset = {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
};
const busy = new Set<string>();
const partial = (asset: Asset) => `.${asset.name}.${asset.sha256}.partial`;

function checkAsset(asset: Asset, runtime = false) {
  const hf = /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[a-f0-9]{40}\/[\w./-]+$/;
  const release =
    /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/v\d+\.\d+\.\d+\/[\w.-]+$/;
  if (
    !/^[\w-][\w.-]{0,126}[\w-]$/.test(asset.name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(asset.name) ||
    !Number.isSafeInteger(asset.bytes) ||
    asset.bytes <= 0 ||
    asset.bytes > 1_000_000_000 ||
    !/^[a-f0-9]{64}$/.test(asset.sha256) ||
    new URL(asset.url).href !== asset.url ||
    !(hf.test(asset.url) || asset.url === lexicon || (runtime && release.test(asset.url)))
  )
    throw new Error("Invalid voice asset");
}

function filesFor(id: PackId): readonly Asset[] {
  if (!Object.hasOwn(packFiles, id)) throw new Error("Unknown voice pack");
  const files = packFiles[id];
  if (
    !files.length ||
    files.length > 64 ||
    new Set(files.map((file) => file.name.toLowerCase())).size !== files.length ||
    files.reduce((total, file) => total + file.bytes, 0) > 1_000_000_000
  )
    throw new Error("Invalid pack manifest");
  for (const file of files) {
    checkAsset(file);
    if (file.url === lexicon && (id === "kokoro" || id === "kokoro-full"))
      throw new Error("Invalid lexicon");
  }
  return files;
}

async function inspect(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

export async function directory(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await inspect(path);
  if (info && !info.isDirectory()) throw new Error("Unsafe voice directory");
  if (
    info &&
    process.platform !== "win32" &&
    ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
  )
    throw new Error("Voice storage must be private");
  return !!info;
}

async function regular(path: string) {
  const info = await inspect(path);
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("Unsafe voice file");
  return info;
}

export async function verifyAsset(
  path: string,
  asset: Pick<Asset, "bytes" | "sha256">,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const before = await regular(path);
  if (!before || before.size !== asset.bytes) return false;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const same = (info: typeof before | null) =>
      info &&
      info.dev === before.dev &&
      info.ino === before.ino &&
      info.size === asset.bytes &&
      info.mtimeMs === before.mtimeMs;
    if (!same(await handle.stat())) throw new Error("Voice file changed");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(asset.bytes, 256 * 1024));
    let offset = 0;
    while (offset < asset.bytes) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, asset.bytes - offset),
        offset,
      );
      if (!bytesRead) return false;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (!same(await regular(path))) throw new Error("Voice file changed");
    return hash.digest("hex") === asset.sha256;
  } finally {
    await handle.close();
  }
}

async function exclusive(path: string, action: () => Promise<void>) {
  const key = resolve(path);
  if (busy.has(key)) throw new Error("Voice download busy");
  busy.add(key);
  try {
    await action();
  } finally {
    busy.delete(key);
  }
}

/** Internal caller supplies a build-pinned manifest entry, never renderer input. */
export async function downloadAsset(
  directoryPath: string,
  requested: Asset,
  signal: AbortSignal,
  progress: (received: number) => void,
) {
  const matches = (file: Asset) =>
    file.name === requested.name &&
    file.url === requested.url &&
    file.bytes === requested.bytes &&
    file.sha256 === requested.sha256;
  const pinned = [...Object.values(packFiles).flat(), runtimeArchive].find(matches);
  if (!pinned) throw new Error("Unpinned voice asset");
  const asset = { ...pinned };
  checkAsset(asset, asset.url === runtimeArchive.url);
  const target = join(directoryPath, asset.name);
  return exclusive(target, async () => {
    signal.throwIfAborted();
    await directory(directoryPath, true);
    const previous = await regular(target);
    if (previous) {
      if (await verifyAsset(target, asset, signal)) {
        progress(asset.bytes);
        signal.throwIfAborted();
        return;
      }
      const stage = basename(directoryPath);
      const owned =
        pinned === runtimeArchive
          ? stage === ".runtime.installing"
          : Object.entries(packFiles).some(
              ([id, files]) => stage === `.${id}.installing` && files.some(matches),
            );
      if (!owned || (process.getuid && previous.uid !== process.getuid()))
        throw new Error("Invalid existing voice asset");
    }
    const temp = join(directoryPath, partial(asset));
    await transferPartial(directoryPath, temp, asset.bytes, new URL(asset.url), signal, progress);
    signal.throwIfAborted();
    if (!(await verifyAsset(temp, asset, signal))) {
      if (await regular(temp)) await unlink(temp);
      throw new Error("Voice asset checksum mismatch");
    }
    const current = await regular(target);
    if (
      current?.dev !== previous?.dev ||
      current?.ino !== previous?.ino ||
      current?.ctimeMs !== previous?.ctimeMs
    )
      throw new Error("Voice asset changed");
    signal.throwIfAborted();
    await rename(temp, target);
  });
}

async function entries(path: string, files: readonly Asset[], staging: boolean) {
  const allowed = new Set(files.map((file) => file.name));
  if (staging) for (const file of files) allowed.add(partial(file));
  const names = await readdir(path);
  for (const name of names) {
    if (!allowed.has(name) || !(await regular(join(path, name))))
      throw new Error("Unexpected voice pack entry");
  }
  return names;
}

async function complete(path: string, files: readonly Asset[], signal?: AbortSignal) {
  if (!(await directory(path)) || (await entries(path, files, false)).length !== files.length)
    return false;
  for (const file of files)
    if (!(await verifyAsset(join(path, file.name), file, signal))) return false;
  return true;
}

export async function verifyPack(root: string, id: PackId): Promise<boolean> {
  try {
    const files = filesFor(id);
    return (await directory(root)) && (await complete(join(root, id), files));
  } catch {
    return false;
  }
}

export async function preparePack(root: string, id: PackId) {
  const files = filesFor(id);
  await directory(root, true);
  const stage = join(root, `.${id}.installing`);
  await directory(stage, true);
  await entries(stage, files, true);
  return stage;
}

export async function installPack(
  root: string,
  id: PackId,
  signal: AbortSignal,
  progress: (received: number) => void,
) {
  const files = filesFor(id);
  const target = join(root, id);
  return exclusive(target, async () => {
    signal.throwIfAborted();
    await directory(root, true);
    if (await directory(target)) {
      if (!(await complete(target, files, signal)))
        throw new Error("Remove the damaged voice pack before installing");
      progress(files.reduce((total, file) => total + file.bytes, 0));
      signal.throwIfAborted();
      return;
    }
    const stage = await preparePack(root, id);
    let received = 0;
    for (const file of files) {
      await downloadAsset(stage, file, signal, (amount) => progress(received + amount));
      received += file.bytes;
    }
    if (!(await complete(stage, files, signal)) || (await inspect(target)))
      throw new Error("Voice pack verification failed");
    signal.throwIfAborted();
    await rename(stage, target);
  });
}

export async function removePack(root: string, id: PackId) {
  const files = filesFor(id);
  return exclusive(join(root, id), async () => {
    if (!(await directory(root))) return;
    for (const staging of [false, true]) {
      const path = join(root, staging ? `.${id}.installing` : id);
      if (!(await directory(path))) continue;
      const names = await entries(path, files, staging);
      for (const name of names) await unlink(join(path, name));
      await rmdir(path);
    }
  });
}
