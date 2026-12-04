import { createHash, randomBytes, type Hash } from "node:crypto";
import { constants } from "node:fs";
import { createReadStream } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import path from "node:path";
import { browserUploadError } from "./browserUpload.errors";
import type { BrowserUploadChunk, BrowserUploadSession } from "./browserUpload";
import {
  verifyBrowserUploadChunk,
  isBrowserUploadBinding,
  type BrowserUploadBinding,
} from "./browserUpload.manifest.ts";
import { TRANSFER_UPLOAD_PART_BYTES } from "@bigbud/contracts/transfer/transfer.limits.ts";

const METADATA = ".bigbud-browser-upload-session";
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
interface Metadata {
  readonly transferId: string;
  readonly owner: string;
  readonly filename: string;
  readonly size: number;
  readonly binding?: BrowserUploadBinding;
  readonly sha256?: string;
  readonly sha256Computed: boolean;
  readonly createdAt: number;
  completedAt: number | null;
  consumed: boolean;
}

const locks = new Map<string, Promise<void>>();
const hashes = new Map<string, { readonly offset: number; readonly hash: Hash }>();

export function forgetBrowserUploadHash(session: BrowserUploadSession): void {
  hashes.delete(session.sessionDir);
}

export async function withBrowserUploadLock<T>(
  session: BrowserUploadSession,
  task: () => Promise<T>,
): Promise<T> {
  const key = session.sessionDir;
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  locks.set(key, queued);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (locks.get(key) === queued) locks.delete(key);
  }
}

async function checkedFile(
  session: BrowserUploadSession,
  name: string,
  flags = constants.O_RDONLY,
) {
  const filePath = path.join(session.sessionDir, name);
  const before = await lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink()) throw browserUploadError("UnsafePath");
  const handle = await open(filePath, flags | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    const after = await lstat(filePath);
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino
    ) {
      throw browserUploadError("UnsafePath");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readBrowserUploadSession(session: BrowserUploadSession): Promise<Metadata> {
  let handle;
  try {
    handle = await checkedFile(session, METADATA);
    const metadata = JSON.parse(await handle.readFile("utf8")) as Metadata;
    if (
      metadata.transferId !== session.transferId ||
      metadata.owner !== session.owner ||
      !metadata.filename ||
      (metadata.binding !== undefined &&
        !isBrowserUploadBinding(metadata.binding, metadata.size)) ||
      !Number.isSafeInteger(metadata.size) ||
      metadata.size < 0 ||
      (metadata.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(metadata.sha256)) ||
      typeof metadata.sha256Computed !== "boolean" ||
      (metadata.completedAt !== null &&
        (!metadata.sha256Computed || !/^[0-9a-f]{64}$/.test(metadata.sha256 ?? ""))) ||
      typeof metadata.consumed !== "boolean" ||
      (metadata.completedAt !== null && !Number.isFinite(metadata.completedAt))
    ) {
      throw browserUploadError("UnsafePath");
    }
    return metadata;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw browserUploadError("StorageFull");
    if (error instanceof Error && "code" in error) throw error;
    throw browserUploadError("UnsafePath");
  } finally {
    await handle?.close();
  }
}

async function save(session: BrowserUploadSession, metadata: Metadata): Promise<void> {
  const metadataPath = path.join(session.sessionDir, METADATA);
  const existing = await checkedFile(session, METADATA);
  await existing.close();
  const temp = `${metadataPath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const handle = await open(
      temp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(JSON.stringify(metadata));
    } finally {
      await handle.close();
    }
    await rename(temp, metadataPath);
  } catch (error) {
    await import("node:fs/promises")
      .then(({ rm }) => rm(temp, { force: true }))
      .catch(() => undefined);
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw browserUploadError("StorageFull");
    throw error;
  }
}

async function hashExisting(session: BrowserUploadSession, size: number): Promise<Hash> {
  const cached = hashes.get(session.sessionDir);
  if (cached?.offset === size) return cached.hash;
  const hash = createHash("sha256");
  const handle = await checkedFile(session, "source");
  try {
    const info = await handle.stat();
    if (info.size !== size) throw browserUploadError("UnsafePath");
    for await (const part of createReadStream(path.join(session.sessionDir, "source"), {
      fd: handle.fd,
      autoClose: false,
    }))
      hash.update(part);
    const after = await lstat(path.join(session.sessionDir, "source"));
    if (after.dev !== info.dev || after.ino !== info.ino) throw browserUploadError("UnsafePath");
  } finally {
    await handle.close();
  }
  hashes.set(session.sessionDir, { offset: size, hash });
  return hash;
}

async function finalize(session: BrowserUploadSession, metadata: Metadata): Promise<void> {
  const handle = await checkedFile(session, "source");
  let actualSha256: string;
  try {
    const info = await handle.stat();
    if (info.size !== metadata.size) throw browserUploadError("Incomplete");
    const hash = await hashExisting(session, info.size);
    actualSha256 = hash.copy().digest("hex");
    if (metadata.sha256 !== undefined && actualSha256 !== metadata.sha256)
      throw browserUploadError("HashMismatch");
  } finally {
    await handle.close();
  }
  await save(session, {
    ...metadata,
    sha256: actualSha256,
    sha256Computed: true,
    completedAt: Date.now(),
  });
  hashes.delete(session.sessionDir);
}

export async function verifyRetainedUpload(
  session: BrowserUploadSession,
  binding: BrowserUploadBinding,
  filename: string,
  size: number,
): Promise<number> {
  const metadata = await readBrowserUploadSession(session);
  if (
    metadata.consumed ||
    metadata.filename !== filename ||
    metadata.size !== size ||
    metadata.binding?.keyHash !== binding.keyHash ||
    metadata.binding.chunks.some((chunk, index) => chunk !== binding.chunks[index])
  )
    throw browserUploadError("InvalidMetadata");
  const handle = await checkedFile(session, "source", constants.O_RDWR);
  try {
    const received = (await handle.stat()).size;
    if (received > size) throw browserUploadError("InvalidOffset");
    const verified = received === size ? size : received - (received % TRANSFER_UPLOAD_PART_BYTES);
    const buffer = Buffer.alloc(Math.min(verified, TRANSFER_UPLOAD_PART_BYTES));
    for (let offset = 0; offset < verified; offset += TRANSFER_UPLOAD_PART_BYTES) {
      const count = Math.min(verified - offset, buffer.length);
      let read = 0;
      while (read < count) {
        const { bytesRead } = await handle.read(buffer, read, count - read, offset + read);
        if (!bytesRead) throw browserUploadError("InvalidOffset");
        read += bytesRead;
      }
      verifyBrowserUploadChunk(binding, size, offset, buffer.subarray(0, count));
    }
    if (verified !== received) await handle.truncate(verified);
    if (verified === size && metadata.completedAt === null) await finalize(session, metadata);
    return verified;
  } finally {
    await handle.close();
  }
}

export async function appendBrowserUploadChunk(
  session: BrowserUploadSession,
  chunk: BrowserUploadChunk,
): Promise<{ readonly nextOffset: number; readonly complete: boolean }> {
  const metadata = await readBrowserUploadSession(session);
  if (chunk.entryIndex !== 0) throw browserUploadError("InvalidEntry");
  if (!Number.isSafeInteger(chunk.offset) || chunk.offset < 0)
    throw browserUploadError("InvalidOffset");
  if (chunk.data.length % 4 !== 0 || chunk.data.length > Math.ceil(MAX_CHUNK_BYTES / 3) * 4)
    throw browserUploadError("InvalidMetadata");
  const bytes = Buffer.from(chunk.data, "base64");
  if (bytes.toString("base64") !== chunk.data) throw browserUploadError("InvalidMetadata");
  if (bytes.length === 0 || bytes.byteLength > MAX_CHUNK_BYTES)
    throw browserUploadError("ChunkTooLarge");
  if (metadata.binding)
    verifyBrowserUploadChunk(metadata.binding, metadata.size, chunk.offset, bytes);
  const handle = await checkedFile(session, "source", constants.O_RDWR);
  let size: number;
  let runningHash: Hash | undefined;
  try {
    size = (await handle.stat()).size;
    if (metadata.completedAt !== null) {
      if (chunk.offset + bytes.length <= size) {
        const prior = Buffer.alloc(bytes.length);
        await handle.read(prior, 0, prior.length, chunk.offset);
        if (prior.equals(bytes)) return { nextOffset: size, complete: true };
      }
      throw browserUploadError("InvalidOffset");
    }
    if (chunk.offset < size) {
      if (chunk.offset + bytes.length > size) throw browserUploadError("InvalidOffset");
      const prior = Buffer.alloc(bytes.length);
      await handle.read(prior, 0, prior.length, chunk.offset);
      if (!prior.equals(bytes)) throw browserUploadError("InvalidOffset");
      return { nextOffset: size, complete: false };
    }
    if (chunk.offset !== size || size + bytes.length > metadata.size)
      throw browserUploadError("InvalidOffset");
    runningHash = await hashExisting(session, size);
    let written = 0;
    while (written < bytes.length) {
      const result = await handle.write(bytes, written, bytes.length - written, size + written);
      if (!result.bytesWritten) throw browserUploadError("StorageFull");
      written += result.bytesWritten;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw browserUploadError("StorageFull");
    throw error;
  } finally {
    await handle.close();
  }
  if (!runningHash) throw browserUploadError("UnsafePath");
  runningHash.update(bytes);
  const nextOffset = chunk.offset + bytes.length;
  hashes.set(session.sessionDir, { offset: nextOffset, hash: runningHash });
  if (nextOffset === metadata.size) {
    const actualSha256 = runningHash.copy().digest("hex");
    if (metadata.sha256 !== undefined && actualSha256 !== metadata.sha256)
      throw browserUploadError("HashMismatch");
    await finalize(session, metadata);
    return { nextOffset, complete: true };
  }
  return { nextOffset, complete: false };
}

export async function finalizeBrowserUpload(
  session: BrowserUploadSession,
  consume = false,
): Promise<string> {
  let current = await readBrowserUploadSession(session);
  if (current.completedAt === null) {
    if (current.size !== 0) throw browserUploadError("Incomplete");
    await finalize(session, current);
    current = await readBrowserUploadSession(session);
  }
  if (consume) {
    if (current.consumed) throw browserUploadError("AlreadyConsumed");
    await save(session, { ...current, consumed: true });
  }
  return path.join(session.sessionDir, "source");
}
