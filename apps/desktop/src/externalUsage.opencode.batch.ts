import * as FS from "node:fs/promises";
import * as Path from "node:path";
import { readOpenCodeWorkerPage } from "./externalUsage.opencode.batchClient.ts";
import type { ExternalUsageRecord } from "./externalUsage.parse.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import type {
  OpenCodeBatchInput,
  OpenCodeBatchOutput,
} from "./externalUsage.opencode.worker.batch.ts";

interface OpenCodeFileIdentity {
  readonly path: string;
  readonly signature: string;
}

/** Serializable scan position; paths and file metadata stay in the desktop main process. */
export interface OpenCodeBatchCheckpoint {
  readonly version: 1;
  readonly range: ServerUsageRange;
  readonly generatedAtMs: number;
  readonly files: ReadonlyArray<OpenCodeFileIdentity>;
  readonly fileIndex: number;
  readonly tableIndex: number;
  readonly cursorRowid: number | null;
  readonly cursorCreated: number | null;
}

export interface OpenCodeUsageBatchResult {
  readonly uncombinedCounters?: NonNullable<ExternalUsageRecord["uncombinedCounters"]>;
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly checkpoint: OpenCodeBatchCheckpoint | null;
  readonly done: boolean;
  readonly detected: boolean;
  readonly partial: boolean;
  /** Discard all accumulated records and restart from a null checkpoint. */
  readonly reset?: boolean;
}

const OPEN_CODE_BATCH_DATABASE_LIMIT = 16;

async function listDatabaseIdentities(roots: ReadonlyArray<string>) {
  const files: OpenCodeFileIdentity[] = [];
  let detected = false;
  let partial = false;
  for (const root of roots) {
    let rootInfo;
    try {
      rootInfo = await FS.lstat(root);
    } catch {
      continue;
    }
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      partial = true;
      continue;
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = await FS.realpath(root);
    } catch {
      partial = true;
      continue;
    }
    if (canonicalRoot !== root) {
      partial = true;
      continue;
    }
    let names: string[];
    try {
      names = await FS.readdir(root);
    } catch {
      partial = true;
      continue;
    }
    const candidates = names
      .filter((name) => /^opencode(?:-[\w-]+)?\.db$/.test(name))
      .toSorted(
        (a, b) => Number(b === "opencode.db") - Number(a === "opencode.db") || a.localeCompare(b),
      );
    if (candidates.length > OPEN_CODE_BATCH_DATABASE_LIMIT - files.length) partial = true;
    for (const name of candidates.slice(0, OPEN_CODE_BATCH_DATABASE_LIMIT - files.length)) {
      const file = Path.join(root, name);
      try {
        const info = await FS.lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || (await FS.realpath(file)) !== file) {
          partial = true;
          continue;
        }
        detected = true;
        let wal = "missing";
        try {
          const walInfo = await FS.lstat(`${file}-wal`);
          if (!walInfo.isFile() || walInfo.isSymbolicLink()) {
            partial = true;
            continue;
          }
          wal = `${walInfo.dev}:${walInfo.ino}:${walInfo.size}:${walInfo.mtimeMs}:${walInfo.ctimeMs}`;
        } catch {
          // A missing WAL is the normal clean-database state.
        }
        files.push({
          path: file,
          signature: `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}:${wal}`,
        });
      } catch {
        partial = true;
      }
    }
  }
  return { files, detected, partial };
}

/** Reads at most one 500-candidate, read-only SQLite page per call. */
export async function readOpenCodeUsageBatch(
  roots: ReadonlyArray<string>,
  range: ServerUsageRange,
  generatedAtMs: number,
  checkpoint: OpenCodeBatchCheckpoint | null,
  shouldContinue: () => boolean,
  readPage: (
    input: OpenCodeBatchInput,
    signature: string,
    shouldContinue: () => boolean,
  ) => Promise<OpenCodeBatchOutput | null> = readOpenCodeWorkerPage,
): Promise<OpenCodeUsageBatchResult> {
  const inventory = await listDatabaseIdentities(roots);
  if (!shouldContinue()) {
    return {
      records: [],
      checkpoint,
      done: false,
      detected: inventory.detected,
      partial: inventory.partial,
    };
  }
  if (
    checkpoint &&
    (checkpoint.version !== 1 ||
      checkpoint.range !== range ||
      checkpoint.generatedAtMs !== generatedAtMs ||
      checkpoint.files.length !== inventory.files.length ||
      checkpoint.files.some(
        (file, index) =>
          file.path !== inventory.files[index]?.path ||
          file.signature !== inventory.files[index]?.signature,
      ))
  ) {
    return {
      records: [],
      checkpoint: null,
      done: false,
      detected: true,
      partial: true,
      reset: true,
    };
  }
  if (inventory.files.length === 0) {
    return {
      records: [],
      checkpoint: null,
      done: true,
      detected: inventory.detected,
      partial: inventory.partial,
    };
  }
  const position: OpenCodeBatchCheckpoint = checkpoint ?? {
    version: 1,
    range,
    generatedAtMs,
    files: inventory.files,
    fileIndex: 0,
    tableIndex: 0,
    cursorRowid: null,
    cursorCreated: null,
  };
  if (position.fileIndex >= inventory.files.length) {
    return {
      records: [],
      checkpoint: null,
      done: true,
      detected: true,
      partial: inventory.partial,
    };
  }
  const file = inventory.files[position.fileIndex]!;
  const workerInput: OpenCodeBatchInput = {
    file: file.path,
    range,
    generatedAtMs,
    tableIndex: position.tableIndex,
    cursorRowid: position.cursorRowid,
    cursorCreated: position.cursorCreated,
  };
  const worker = await readPage(workerInput, file.signature, shouldContinue);
  if (!shouldContinue()) {
    return {
      records: [],
      checkpoint: position,
      done: false,
      detected: true,
      partial: inventory.partial,
    };
  }
  const after = await listDatabaseIdentities(roots);
  if (
    after.files.length !== inventory.files.length ||
    after.files.some(
      (item, index) =>
        item.path !== inventory.files[index]?.path ||
        item.signature !== inventory.files[index]?.signature,
    )
  ) {
    return {
      records: [],
      checkpoint: null,
      done: false,
      detected: true,
      partial: true,
      reset: true,
    };
  }
  if (!worker) {
    // A worker failure is not a change of identity. Preserve already verified results,
    // mark the scan partial and advance past the failed file rather than restarting forever.
    const fileIndex = position.fileIndex + 1;
    const done = fileIndex >= inventory.files.length;
    return {
      records: [],
      checkpoint: done
        ? null
        : { ...position, fileIndex, tableIndex: 0, cursorRowid: null, cursorCreated: null },
      done,
      detected: true,
      partial: true,
    };
  }
  const fileDone = worker.done;
  const fileIndex = fileDone ? position.fileIndex + 1 : position.fileIndex;
  const done = fileIndex >= inventory.files.length;
  const next = done
    ? null
    : {
        ...position,
        fileIndex,
        tableIndex: fileDone ? 0 : worker.nextTableIndex,
        cursorRowid: fileDone ? null : worker.cursorRowid,
        cursorCreated: fileDone ? null : worker.cursorCreated,
      };
  return {
    records: worker.records,
    ...(worker.uncombinedCounters ? { uncombinedCounters: worker.uncombinedCounters } : {}),
    checkpoint: next,
    done,
    detected: inventory.detected || worker.detected,
    partial: inventory.partial || after.partial || worker.partial,
  };
}
