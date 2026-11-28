/**
 * E4c review finding 1: large patch saves bring their inserted bytes to the server in parts
 * (`projects.writeFileUpload`) before the save itself, so no WebSocket message carries a whole
 * insert. Each upload is held by the save's operation id, bound to its total size, and charged
 * to the server's patch memory budget for as long as it lives. A part may start anywhere up to
 * what is held (a part whose reply was lost is sent again) and the reply says how much is held,
 * so a client that reconnects continues from there; an upload the server never had answers 0.
 * Uploads are dropped when the save takes them and finishes, whenever `projects.writeFile`
 * for the operation ends without taking them (second review, finding 1), on `abort`, and after
 * `PATCH_UPLOAD_IDLE_MS` without a part. Each upload belongs to the connection that opened it
 * (finding 6): another connection can't add to it, abort it or take it. An insert above
 * `PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES` (the whole memory budget) is refused typed
 * (finding 3), so the budget's charge is always the real size.
 *
 * @module WorkspaceFilePatch.upload
 */
import { PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES } from "@bigbud/contracts/workspace/projectWritePatch.ts";

import { FullReadBudget, WorkspaceFullReadBusyError } from "./WorkspaceFileFullRead.budget.ts";

const MiB = 1024 * 1024;
export const PATCH_UPLOAD_IDLE_MS = 2 * 60_000;
/**
 * Inserted bytes held at once for patch saves (uploads and inline inserts alike), and the
 * largest insert one save may carry.
 */
export const PATCH_MEMORY_MAX_BYTES = PROJECT_WRITE_PATCH_MAX_INSERTED_BYTES;
export const PATCH_MEMORY_LARGE_BYTES = 64 * MiB;
export const PATCH_MEMORY_MAX_LARGE = 2;
export const PATCH_MEMORY_WAIT_MS = 15_000;
export const PATCH_MAX_UPLOADS = 32;

/** The memory every patch save's inserted bytes share. */
export const patchMemoryBudget = new FullReadBudget({
  largeBytes: PATCH_MEMORY_LARGE_BYTES,
  maxLarge: PATCH_MEMORY_MAX_LARGE,
  maxBytes: PATCH_MEMORY_MAX_BYTES,
  waitMs: PATCH_MEMORY_WAIT_MS,
});

/** The server can't hold another large save right now. */
export class PatchServerBusyError extends Error {
  readonly _tag = "PatchServerBusyError";
  constructor() {
    super("The server is busy with other large saves. Try again in a moment.");
    this.name = "PatchServerBusyError";
  }
}

/** The insert is larger than this server or the target takes in one save. */
export class PatchUploadTooLargeError extends Error {
  readonly _tag = "PatchUploadTooLargeError";
  constructor(readonly maxBytes: number) {
    super(
      `This edit inserts more than ${maxBytes >= MiB ? `${Math.floor(maxBytes / MiB)} MiB` : `${maxBytes} bytes`} at once, more than one save can carry. Save it in smaller steps.`,
    );
    this.name = "PatchUploadTooLargeError";
  }
}

/** Takes room for `bytes`; the busy error replaces the budget's own. */
export async function acquirePatchMemory(bytes: number, signal?: AbortSignal) {
  try {
    return await patchMemoryBudget.acquire(bytes, signal);
  } catch (cause) {
    if (cause instanceof WorkspaceFullReadBusyError) throw new PatchServerBusyError();
    throw cause;
  }
}

interface Upload {
  /** The connection that opened it. */
  readonly owner: string;
  readonly bytes: Uint8Array;
  received: number;
  release: () => void;
  timer: ReturnType<typeof setTimeout>;
  /** A save took it: parts and aborts no longer touch it. */
  taken: boolean;
}

const uploads = new Map<string, Upload>();
/** Operation ids whose first part is waiting for memory. */
const pending = new Map<string, Promise<Upload>>();

function drop(operationId: string, upload: Upload) {
  clearTimeout(upload.timer);
  if (uploads.get(operationId) === upload) uploads.delete(operationId);
  upload.release();
}

function idle(operationId: string, upload: Upload) {
  clearTimeout(upload.timer);
  upload.timer = setTimeout(() => {
    if (!upload.taken) drop(operationId, upload);
  }, PATCH_UPLOAD_IDLE_MS);
  upload.timer.unref?.();
}

async function open(owner: string, operationId: string, totalBytes: number, maxBytes: number) {
  if (maxBytes <= 0) throw new RangeError("This backend can't save patches.");
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 1)
    throw new RangeError("This save's size is invalid.");
  const limit = Math.min(maxBytes, PATCH_MEMORY_MAX_BYTES);
  if (totalBytes > limit) throw new PatchUploadTooLargeError(limit);
  if (uploads.size + pending.size >= PATCH_MAX_UPLOADS) throw new PatchServerBusyError();
  const release = await acquirePatchMemory(totalBytes);
  const upload: Upload = {
    owner,
    bytes: new Uint8Array(totalBytes),
    received: 0,
    release,
    timer: setTimeout(() => undefined, 0),
    taken: false,
  };
  uploads.set(operationId, upload);
  idle(operationId, upload);
  return upload;
}

/** Stores one part; answers the bytes held from 0 (see the module comment). */
export async function receivePatchUploadPart(input: {
  /** The connection sending it. */
  readonly owner: string;
  readonly operationId: string;
  readonly totalBytes: number;
  readonly offset: number;
  readonly data: Uint8Array;
  readonly abort?: boolean | undefined;
  readonly maxBytes: number;
}): Promise<number> {
  const { owner, operationId, totalBytes, offset, data } = input;
  let upload = uploads.get(operationId);
  if (upload && upload.owner !== owner) {
    if (input.abort) return 0;
    throw new RangeError("This save belongs to another connection.");
  }
  if (input.abort) {
    if (upload && !upload.taken) drop(operationId, upload);
    return 0;
  }
  if (upload?.taken) throw new RangeError("This save is already running.");
  if (upload && upload.bytes.byteLength !== totalBytes) {
    drop(operationId, upload);
    upload = undefined;
  }
  if (!upload) {
    if (offset !== 0) return 0;
    const waiting =
      pending.get(operationId) ?? open(owner, operationId, totalBytes, input.maxBytes);
    pending.set(operationId, waiting);
    try {
      upload = await waiting;
    } finally {
      pending.delete(operationId);
    }
    if (upload.owner !== owner) throw new RangeError("This save belongs to another connection.");
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + data.byteLength > totalBytes)
    throw new RangeError("This part doesn't fit the save.");
  if (offset > upload.received) return upload.received;
  upload.bytes.set(data, offset);
  upload.received = offset + data.byteLength;
  idle(operationId, upload);
  return upload.received;
}

/**
 * Hands a complete upload to its save; the returned `release` frees it once the save ends.
 * Undefined when the bytes aren't all there (never arrived, expired, or the server restarted).
 */
export function takePatchUpload(
  operationId: string,
  totalBytes: number,
): { readonly bytes: Uint8Array; readonly release: () => void } | undefined {
  const upload = uploads.get(operationId);
  if (!upload || upload.taken) return undefined;
  if (upload.bytes.byteLength !== totalBytes || upload.received !== totalBytes) return undefined;
  upload.taken = true;
  clearTimeout(upload.timer);
  return { bytes: upload.bytes, release: () => drop(operationId, upload) };
}

/** Whether `owner` may use the operation's upload (true when there is none). */
export function patchUploadOwnedBy(operationId: string, owner: string): boolean {
  const upload = uploads.get(operationId);
  return !upload || upload.owner === owner;
}

/** Drops the operation's upload unless a running save holds it (every `writeFile` exit). */
export function discardPatchUpload(operationId: string, owner: string): void {
  const upload = uploads.get(operationId);
  if (upload && upload.owner === owner && !upload.taken) drop(operationId, upload);
}

/** Uploads held (tests and diagnostics). */
export function patchUploadCount(): number {
  return uploads.size;
}
