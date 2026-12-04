import { timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { browserUploadError } from "./browserUpload.errors";
import { isBrowserUploadBinding, type BrowserUploadBinding } from "./browserUpload.manifest.ts";
import {
  appendBrowserUploadChunk,
  finalizeBrowserUpload,
  forgetBrowserUploadHash,
  verifyRetainedUpload,
  withBrowserUploadLock,
} from "./browserUpload.session";

export { BrowserUploadError } from "./browserUpload.errors";
export const TRANSFER_BROWSER_UPLOAD_MAX_BYTES = 1_099_511_627_776;
export const BROWSER_UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[0-9a-f]{32}$/;
const MARKER = ".bigbud-browser-upload-owner";
const METADATA = ".bigbud-browser-upload-session";

export interface BrowserUploadBegin {
  readonly transferId: string;
  readonly owner: string;
  readonly filename: string;
  readonly size: number;
  readonly sha256?: string;
  readonly binding?: BrowserUploadBinding;
}

export interface RetainedBrowserUpload {
  readonly session: BrowserUploadSession;
  readonly size: number;
  readonly createdAt: number;
}

export interface BrowserUploadSession {
  readonly stateDir: string;
  readonly sessionDir: string;
  readonly transferId: string;
  readonly owner: string;
}

export interface BrowserUploadChunk {
  readonly entryIndex: number;
  readonly offset: number;
  readonly data: string;
}

function validateId(id: string): void {
  if (!ID_PATTERN.test(id)) throw browserUploadError("InvalidTransferId");
}

function isValidFilename(filename: string): boolean {
  return (
    filename.length > 0 &&
    filename !== "." &&
    filename !== ".." &&
    filename.length <= 255 &&
    !filename.includes("/") &&
    !filename.includes("\\") &&
    ![...filename].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validateBegin(begin: BrowserUploadBegin): void {
  validateId(begin.transferId);
  if (!begin.owner || !isValidFilename(begin.filename)) {
    throw browserUploadError("InvalidMetadata");
  }
  if (
    !Number.isSafeInteger(begin.size) ||
    begin.size < 0 ||
    begin.size > TRANSFER_BROWSER_UPLOAD_MAX_BYTES
  ) {
    throw browserUploadError("SizeLimit");
  }
  if (begin.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(begin.sha256))
    throw browserUploadError("InvalidMetadata");
}

async function withStorageErrors<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw browserUploadError("StorageFull");
    throw error;
  }
}

async function safeRoot(stateDir: string): Promise<string> {
  await withStorageErrors(() => mkdir(stateDir, { recursive: true, mode: 0o700 }));
  const requestedInfo = await lstat(stateDir);
  if (!requestedInfo.isDirectory() || requestedInfo.isSymbolicLink())
    throw browserUploadError("UnsafePath");
  const root = await realpath(stateDir);
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw browserUploadError("UnsafePath");
  const staging = path.join(root, "browser-upload-staging");
  try {
    await mkdir(staging, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stagingInfo = await lstat(staging);
  if (
    !stagingInfo.isDirectory() ||
    stagingInfo.isSymbolicLink() ||
    (stagingInfo.mode & 0o077) !== 0 ||
    (await realpath(staging)) !== staging
  ) {
    throw browserUploadError("UnsafePath");
  }
  return staging;
}

async function writeExclusive(filePath: string, content: string): Promise<void> {
  const handle = await open(
    filePath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
}

async function ownedDirectory(session: BrowserUploadSession): Promise<void> {
  validateId(session.transferId);
  const base = await safeRoot(session.stateDir);
  if (
    path.join(base, session.transferId) !== session.sessionDir ||
    (await realpath(session.sessionDir)) !== session.sessionDir
  ) {
    throw browserUploadError("UnsafePath");
  }
  const info = await lstat(session.sessionDir);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
    throw browserUploadError("UnsafePath");
  const markerPath = path.join(session.sessionDir, MARKER);
  const markerInfo = await lstat(markerPath);
  if (!markerInfo.isFile() || markerInfo.isSymbolicLink())
    throw browserUploadError("InvalidOwnerMarker");
  const markerHandle = await open(markerPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await markerHandle.stat();
    const current = await lstat(markerPath);
    if (
      opened.dev !== markerInfo.dev ||
      opened.ino !== markerInfo.ino ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino
    )
      throw browserUploadError("InvalidOwnerMarker");
    const marker = await markerHandle.readFile();
    const expected = Buffer.from(session.owner);
    if (marker.length !== expected.length || !timingSafeEqual(marker, expected))
      throw browserUploadError("InvalidOwnerMarker");
  } finally {
    await markerHandle.close();
  }
}

export async function beginBrowserUpload(
  stateDir: string,
  begin: BrowserUploadBegin,
): Promise<BrowserUploadSession> {
  validateBegin(begin);
  return withStorageErrors(async () => {
    const base = await safeRoot(stateDir);
    const sessionDir = path.join(base, begin.transferId);
    await mkdir(sessionDir, { mode: 0o700 });
    await writeExclusive(path.join(sessionDir, MARKER), begin.owner);
    await writeExclusive(
      path.join(sessionDir, METADATA),
      JSON.stringify({
        ...begin,
        sha256Computed: false,
        createdAt: Date.now(),
        completedAt: null,
        consumed: false,
      }),
    );
    const file = await open(
      path.join(sessionDir, "source"),
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await file.close();
    const session = { stateDir, sessionDir, transferId: begin.transferId, owner: begin.owner };
    if (begin.size === 0) await finalizeBrowserUpload(session);
    return session;
  });
}

export function resumeBrowserUpload(
  session: BrowserUploadSession,
  binding: BrowserUploadBinding,
  filename: string,
  size: number,
) {
  return withBrowserUploadLock(session, async () => {
    await ownedDirectory(session);
    return verifyRetainedUpload(session, binding, filename, size);
  });
}

export async function appendBrowserUpload(
  session: BrowserUploadSession,
  chunk: BrowserUploadChunk,
): Promise<{ readonly nextOffset: number; readonly complete: boolean }> {
  return withStorageErrors(() =>
    withBrowserUploadLock(session, async () => {
      await ownedDirectory(session);
      return appendBrowserUploadChunk(session, chunk);
    }),
  );
}

export async function takeFinalizedBrowserUpload(session: BrowserUploadSession): Promise<string> {
  return withStorageErrors(() =>
    withBrowserUploadLock(session, async () => {
      await ownedDirectory(session);
      return finalizeBrowserUpload(session, true);
    }),
  );
}

export async function cancelBrowserUpload(session: BrowserUploadSession): Promise<void> {
  await withStorageErrors(() =>
    withBrowserUploadLock(session, async () => {
      await ownedDirectory(session);
      await rm(session.sessionDir, { recursive: true, force: true });
      forgetBrowserUploadHash(session);
    }),
  );
}

export async function sweepBrowserUploads(
  stateDir: string,
  now = Date.now(),
  retain?: (upload: RetainedBrowserUpload) => void,
): Promise<void> {
  const base = await withStorageErrors(() => safeRoot(stateDir));
  const names = await withStorageErrors(() => readdir(base));
  for (const name of names) {
    if (!ID_PATTERN.test(name)) continue;
    const dir = path.join(base, name);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(dir)) !== dir) continue;
      const markerPath = path.join(dir, MARKER);
      const markerInfo = await lstat(markerPath);
      if (!markerInfo.isFile() || markerInfo.isSymbolicLink()) continue;
      const markerHandle = await open(markerPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      let markerValue: string;
      try {
        const opened = await markerHandle.stat();
        const current = await lstat(markerPath);
        if (
          opened.dev !== markerInfo.dev ||
          opened.ino !== markerInfo.ino ||
          current.dev !== opened.dev ||
          current.ino !== opened.ino
        )
          continue;
        markerValue = await markerHandle.readFile("utf8");
      } finally {
        await markerHandle.close();
      }
      if (!markerValue) continue;
      const session = { stateDir, sessionDir: dir, transferId: name, owner: markerValue };
      const removeOwnedSession = () =>
        withBrowserUploadLock(session, async () => {
          await ownedDirectory(session);
          await rm(dir, { recursive: true, force: true });
          forgetBrowserUploadHash(session);
        });
      let metadata: {
        transferId?: string;
        owner?: string;
        completedAt?: number | null;
        createdAt?: number;
        filename?: string;
        size?: number;
        sha256?: string;
        sha256Computed?: boolean;
        consumed?: boolean;
        binding?: unknown;
      };
      try {
        const metadataPath = path.join(dir, METADATA);
        const metadataInfo = await lstat(metadataPath);
        if (!metadataInfo.isFile() || metadataInfo.isSymbolicLink())
          throw new Error("invalid metadata");
        const metadataHandle = await open(
          metadataPath,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
        );
        try {
          const opened = await metadataHandle.stat();
          if (opened.dev !== metadataInfo.dev || opened.ino !== metadataInfo.ino)
            throw new Error("replaced metadata");
          metadata = JSON.parse(await metadataHandle.readFile("utf8"));
        } finally {
          await metadataHandle.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw error;
        await removeOwnedSession();
        continue;
      }
      if (metadata.owner !== markerValue) {
        await removeOwnedSession();
        continue;
      }
      if (
        metadata.transferId !== name ||
        typeof metadata.createdAt !== "number" ||
        !Number.isFinite(metadata.createdAt) ||
        !metadata.filename ||
        !isValidFilename(metadata.filename) ||
        !Number.isSafeInteger(metadata.size) ||
        (metadata.size as number) < 0 ||
        (metadata.size as number) > TRANSFER_BROWSER_UPLOAD_MAX_BYTES ||
        (metadata.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(metadata.sha256)) ||
        typeof metadata.sha256Computed !== "boolean" ||
        typeof metadata.consumed !== "boolean" ||
        (metadata.completedAt !== null &&
          (typeof metadata.completedAt !== "number" ||
            !Number.isFinite(metadata.completedAt) ||
            !metadata.sha256Computed ||
            !/^[0-9a-f]{64}$/.test(metadata.sha256 ?? "")))
      ) {
        await removeOwnedSession();
        continue;
      }
      if (
        retain &&
        !metadata.consumed &&
        isBrowserUploadBinding(metadata.binding, metadata.size!) &&
        now >= metadata.createdAt &&
        now - metadata.createdAt < BROWSER_UPLOAD_SESSION_TTL_MS
      ) {
        const source = await lstat(path.join(dir, "source"));
        if (source.isFile() && !source.isSymbolicLink() && source.size <= metadata.size!) {
          retain({ session, size: metadata.size!, createdAt: metadata.createdAt });
          continue;
        }
      }
      if (
        metadata.completedAt === null ||
        now - metadata.completedAt > BROWSER_UPLOAD_SESSION_TTL_MS
      ) {
        await removeOwnedSession();
      } else {
        const source = await lstat(path.join(dir, "source")).catch(() => undefined);
        if (!source?.isFile() || source.isSymbolicLink()) await removeOwnedSession();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOSPC")
        throw browserUploadError("StorageFull");
    }
  }
}
