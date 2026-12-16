import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rmdir, unlink } from "node:fs/promises";
import {
  recoverStaleLock,
  regularFile,
  removeKnownDirectory,
  removeLockIfOwned,
  repairableDirectory,
  sameFile,
  secureDirectory,
} from "./runtimePack.fs";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const VERSION = "2.0.4";
const PROTOCOL = 1;
const MAX_BYTES = 100_000_000;
const execFileAsync = promisify(execFile);

export type RuntimeDescriptor = Readonly<{
  version: string;
  protocol: number;
  target: string;
  bytes: number;
  digest: string;
  url: string;
  hosts: readonly string[];
  executable: string;
  models: readonly string[];
  signature: string;
}>;

type RuntimeTrust = Readonly<{
  descriptor: RuntimeDescriptor | null;
  publicKey: string | null;
  platform?: NodeJS.Platform;
  arch?: string;
  fetch?: typeof fetch;
  checkPlatformSignature?: (path: string) => Promise<boolean>;
}>;

// Release evidence must supply these together; production deliberately ships neither yet.
const productionTrust: RuntimeTrust = Object.freeze({ descriptor: null, publicKey: null });

function targetFor(platform: NodeJS.Platform, arch: string) {
  return `${platform}-${arch}`;
}
function signedPayload(descriptor: RuntimeDescriptor) {
  const { signature: _signature, ...payload } = descriptor;
  return Buffer.from(JSON.stringify(payload));
}
function validDescriptor(
  descriptor: RuntimeDescriptor,
  key: string,
  platform: NodeJS.Platform,
  arch: string,
) {
  let url: URL;
  try {
    url = new URL(descriptor.url);
  } catch {
    return false;
  }
  if (
    descriptor.version !== VERSION ||
    descriptor.protocol !== PROTOCOL ||
    descriptor.target !== targetFor(platform, arch) ||
    !Number.isSafeInteger(descriptor.bytes) ||
    descriptor.bytes < 1 ||
    descriptor.bytes > MAX_BYTES ||
    !/^[a-f0-9]{64}$/.test(descriptor.digest) ||
    !descriptor.models.length ||
    descriptor.models.length > 32 ||
    !descriptor.models.every((model) => /^[a-f0-9]{64}$/.test(model)) ||
    new Set(descriptor.models).size !== descriptor.models.length ||
    !/^[A-Za-z0-9._-]+$/.test(descriptor.executable) ||
    descriptor.executable === "." ||
    descriptor.executable === ".." ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !descriptor.hosts.length ||
    !descriptor.hosts.includes(url.hostname) ||
    descriptor.hosts.some((host) => host !== host.toLowerCase() || host.includes("/"))
  )
    return false;
  try {
    const trustedKey = createPublicKey(key);
    return (
      trustedKey.asymmetricKeyType === "ed25519" &&
      verifySignature(
        null,
        signedPayload(descriptor),
        trustedKey,
        Buffer.from(descriptor.signature, "base64"),
      )
    );
  } catch {
    return false;
  }
}

async function checkMacSignature(path: string) {
  try {
    await execFileAsync("/usr/bin/codesign", ["--verify", "--strict", "--deep", path], {
      timeout: 15_000,
      env: { PATH: "/usr/bin:/bin" },
    });
    await execFileAsync("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", path], {
      timeout: 15_000,
      env: { PATH: "/usr/bin:/bin" },
    });
    return true;
  } catch {
    return false;
  }
}

export class VoiceRuntimePack {
  readonly release: {
    digest: string;
    bytes: number;
    version: string;
    models: readonly string[];
  } | null;
  private readonly root: string;
  private readonly descriptor: RuntimeDescriptor | null;
  private readonly key: string | null;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly fetcher: typeof fetch;
  private readonly platformCheck: (path: string) => Promise<boolean>;

  constructor(directory: string, trust: RuntimeTrust = productionTrust) {
    this.root = resolve(directory, "runtime-packs");
    this.descriptor = trust.descriptor;
    this.key = trust.publicKey;
    this.platform = trust.platform ?? process.platform;
    this.arch = trust.arch ?? process.arch;
    this.fetcher = trust.fetch ?? fetch;
    this.platformCheck = trust.checkPlatformSignature ?? checkMacSignature;
    const descriptor = this.descriptor;
    this.release =
      descriptor && this.key && validDescriptor(descriptor, this.key, this.platform, this.arch)
        ? Object.freeze({
            digest: descriptor.digest,
            bytes: descriptor.bytes,
            version: descriptor.version,
            models: Object.freeze([...descriptor.models]),
          })
        : null;
  }

  private trusted() {
    return this.release &&
      this.descriptor &&
      this.key &&
      validDescriptor(this.descriptor, this.key, this.platform, this.arch)
      ? this.descriptor
      : null;
  }

  private async verifyInstalled(descriptor: RuntimeDescriptor) {
    if (this.platform !== "darwin") return null;
    const directory = join(this.root, descriptor.digest);
    const executable = join(directory, descriptor.executable);
    try {
      const rootInfo = await lstat(this.root);
      const dirInfo = await lstat(directory);
      if (
        !rootInfo.isDirectory() ||
        rootInfo.isSymbolicLink() ||
        rootInfo.uid !== process.getuid?.() ||
        (rootInfo.mode & 0o077) !== 0 ||
        !dirInfo.isDirectory() ||
        dirInfo.isSymbolicLink() ||
        dirInfo.uid !== process.getuid?.() ||
        (dirInfo.mode & 0o077) !== 0 ||
        !(await regularFile(executable, descriptor.bytes))
      )
        return null;
      const entries = await readdir(directory);
      if (entries.length !== 1 || entries[0] !== descriptor.executable) return null;
      const handle = await open(executable, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.uid !== process.getuid?.() ||
          opened.nlink !== 1 ||
          opened.size !== descriptor.bytes ||
          opened.size > MAX_BYTES ||
          (opened.mode & 0o111) === 0 ||
          (opened.mode & 0o222) !== 0
        )
          return null;
        const bytes = await handle.readFile();
        if (createHash("sha256").update(bytes).digest("hex") !== descriptor.digest) return null;
        if (!(await this.platformCheck(executable))) return null;
        const after = await lstat(executable);
        if (!after.isFile() || after.isSymbolicLink() || !sameFile(opened, after)) return null;
        const currentDirectory = await lstat(directory);
        if (!sameFile(dirInfo, currentDirectory)) return null;
        return executable;
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  async verifiedPath(): Promise<string | null> {
    const descriptor = this.trusted();
    if (
      !descriptor ||
      !this.key ||
      !validDescriptor(descriptor, this.key, this.platform, this.arch)
    )
      return null;
    return this.verifyInstalled(descriptor);
  }

  async install(signal: AbortSignal, progress: (received: number) => void): Promise<void> {
    const descriptor = this.trusted();
    if (!descriptor || !this.key || this.platform !== "darwin")
      throw new Error("No trusted runtime release for this target");
    signal.throwIfAborted();
    const rootParent = dirname(this.root);
    const parentInfo = await lstat(rootParent);
    if (
      !parentInfo.isDirectory() ||
      parentInfo.isSymbolicLink() ||
      parentInfo.uid !== process.getuid?.()
    )
      throw new Error("Invalid runtime owner directory");
    await secureDirectory(this.root);
    const lockPath = join(this.root, ".install-lock");
    let lock = await open(lockPath, "wx", 0o600).catch(() => null);
    if (!lock) {
      await recoverStaleLock(lockPath);
      lock = await open(lockPath, "wx", 0o600).catch(() => null);
    }
    if (!lock) throw new Error("Another runtime installation is active");
    const lockInfo = await lock.stat();
    const lockToken = `${process.pid}:${randomUUID()}`;
    await lock.writeFile(lockToken);
    await lock.sync();
    const staging = join(this.root, `.staging-${randomUUID()}`);
    let backup: string | null = null;
    try {
      const existing = await this.verifyInstalled(descriptor);
      if (existing) {
        progress(descriptor.bytes);
        return;
      }
      signal.throwIfAborted();
      await mkdir(staging, { mode: 0o700 });
      const tempPath = join(staging, descriptor.executable);
      const file = await open(tempPath, "wx", 0o600);
      try {
        const reader = await this.fetchPinned(descriptor, signal);
        let received = 0;
        const hash = createHash("sha256");
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            signal.throwIfAborted();
            received += value.byteLength;
            if (received > descriptor.bytes || received > MAX_BYTES)
              throw new Error("Runtime exceeds signed size");
            hash.update(value);
            let offset = 0;
            while (offset < value.length) {
              const result = await file.write(value, offset, value.length - offset, null);
              if (!result.bytesWritten) throw new Error("Runtime download stalled");
              offset += result.bytesWritten;
            }
            progress(received);
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        signal.throwIfAborted();
        if (received !== descriptor.bytes || hash.digest("hex") !== descriptor.digest)
          throw new Error("Runtime integrity verification failed");
        await file.sync();
      } finally {
        await file.close();
      }
      await chmod(tempPath, 0o500);
      const stagedInfo = await lstat(tempPath);
      if (
        !validDescriptor(descriptor, this.key, this.platform, this.arch) ||
        !(await this.platformCheck(tempPath))
      )
        throw new Error("Runtime platform signature verification failed");
      const checkedInfo = await lstat(tempPath);
      if (!sameFile(stagedInfo, checkedInfo))
        throw new Error("Staged runtime changed during validation");
      signal.throwIfAborted();
      const finalPath = join(this.root, descriptor.digest);
      const finalInfo = await lstat(finalPath).catch(() => null);
      if (finalInfo) {
        if (!(await repairableDirectory(finalPath, descriptor.executable)))
          throw new Error("Runtime version exists but is not safely repairable");
        backup = join(this.root, `.recovery-${randomUUID()}`);
        await rename(finalPath, backup);
      }
      try {
        await rename(staging, finalPath);
      } catch (error) {
        if (backup) await rename(backup, finalPath).catch(() => undefined);
        backup = null;
        throw error;
      }
      const installed = await this.verifyInstalled(descriptor);
      if (!installed) {
        await rename(finalPath, staging).catch(() => undefined);
        if (backup) await rename(backup, finalPath).catch(() => undefined);
        backup = null;
        throw new Error("Installed runtime failed verification");
      }
      if (backup) await removeKnownDirectory(backup, descriptor.executable);
    } finally {
      await removeKnownDirectory(staging, descriptor.executable);
      if (backup) await removeKnownDirectory(backup, descriptor.executable);
      await lock.close();
      await removeLockIfOwned(lockPath, lockInfo, lockToken);
    }
  }

  private async fetchPinned(descriptor: RuntimeDescriptor, signal: AbortSignal) {
    const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]);
    let url = new URL(descriptor.url);
    for (let redirects = 0; redirects < 6; redirects++) {
      boundedSignal.throwIfAborted();
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        !descriptor.hosts.includes(url.hostname)
      )
        throw new Error("Runtime download host is not pinned");
      const response = await this.fetcher(url, {
        redirect: "manual",
        signal: boundedSignal,
        headers: { "accept-encoding": "identity" },
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (response.status !== 200 || !response.body || response.headers.has("content-encoding")) {
        await response.body?.cancel();
        throw new Error("Runtime download unavailable");
      }
      const length = response.headers.get("content-length");
      if (length && Number(length) !== descriptor.bytes) {
        await response.body.cancel();
        throw new Error("Runtime response size does not match signed descriptor");
      }
      return response.body.getReader();
    }
    throw new Error("Runtime download redirected too many times");
  }

  async remove(): Promise<void> {
    const descriptor = this.trusted();
    if (!descriptor) return;
    const directory = join(this.root, descriptor.digest);
    const rootInfo = await lstat(this.root).catch(() => null);
    if (!rootInfo) return;
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || rootInfo.uid !== process.getuid?.())
      throw new Error("Invalid runtime directory");
    const info = await lstat(directory).catch(() => null);
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.())
      throw new Error("Refusing to remove unmanaged runtime");
    const names = await readdir(directory);
    if (names.length !== 1 || names[0] !== descriptor.executable)
      throw new Error("Refusing to remove unexpected runtime files");
    const executable = join(directory, descriptor.executable);
    if (!(await regularFile(executable, descriptor.bytes)))
      throw new Error("Refusing to remove an invalid runtime executable");
    await unlink(executable);
    await rmdir(directory);
  }
}
