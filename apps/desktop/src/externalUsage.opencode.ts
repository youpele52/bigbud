import * as FS from "node:fs/promises";
import * as Path from "node:path";
import { Worker } from "node:worker_threads";
import type { ExternalUsageRecord } from "./externalUsage.parse.ts";

const MAX_DATABASES = 16;

/** Exact data directories only. Environment overrides must not resolve relative to the app cwd. */
export function resolveOpenCodeUsageRoots(
  home: string,
  platform: NodeJS.Platform,
  xdg?: string,
  ownedProfileRoot?: string,
) {
  const path = platform === "win32" ? Path.win32 : Path.posix;
  const roots = new Set<string>();
  if (ownedProfileRoot && path.isAbsolute(ownedProfileRoot)) {
    roots.add(path.join(ownedProfileRoot, "data", "opencode"));
  }
  if (xdg && path.isAbsolute(xdg)) roots.add(path.join(xdg, "opencode"));
  roots.add(path.join(home, ".local", "share", "opencode"));
  if (platform === "darwin")
    roots.add(path.join(home, "Library", "Application Support", "opencode"));
  if (platform === "win32") roots.add(path.join(home, "AppData", "Roaming", "opencode"));
  return [...roots];
}

interface OpenCodeWorkerResult {
  readonly records: ReadonlyArray<ExternalUsageRecord>;
  readonly detected: boolean;
  readonly partial: boolean;
}

export function runOpenCodeReader(
  files: ReadonlyArray<string>,
  shouldContinue: () => boolean,
  createWorker: () => Worker = () =>
    new Worker(Path.join(__dirname, "externalUsage.opencode.worker.cjs"), {
      workerData: { kind: "local-history-opencode", files },
    }),
) {
  return new Promise<OpenCodeWorkerResult>((resolve) => {
    let worker: Worker;
    try {
      worker = createWorker();
    } catch {
      resolve({ records: [], detected: files.length > 0, partial: true });
      return;
    }
    let settled = false;
    const finish = (result: OpenCodeWorkerResult) => {
      if (settled) return;
      settled = true;
      clearInterval(cancelTimer);
      void worker.terminate();
      resolve(result);
    };
    const cancelTimer = setInterval(() => {
      if (!shouldContinue()) {
        finish({ records: [], detected: files.length > 0, partial: true });
      }
    }, 25);
    worker.once("message", (result: OpenCodeWorkerResult) => finish(result));
    worker.once("error", () => finish({ records: [], detected: files.length > 0, partial: true }));
    worker.once("exit", (code) => {
      if (!settled) {
        finish({ records: [], detected: files.length > 0, partial: true });
      } else if (code !== 0) {
        finish({ records: [], detected: files.length > 0, partial: true });
      }
    });
  });
}

export async function readOpenCodeUsageDatabases(
  roots: ReadonlyArray<string>,
  shouldContinue: () => boolean,
) {
  const files: string[] = [];
  let detected = false;
  let partial = false;
  for (const root of roots) {
    if (!shouldContinue()) break;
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
      names = await FS.readdir(canonicalRoot);
    } catch {
      partial = true;
      continue;
    }
    const databases = names.filter((entry) => /^opencode(?:-[\w-]+)?\.db$/.test(entry));
    const remaining = MAX_DATABASES - files.length;
    if (databases.length > remaining) partial = true;
    for (const name of databases
      .toSorted(
        (a, b) => Number(b === "opencode.db") - Number(a === "opencode.db") || a.localeCompare(b),
      )
      .slice(0, remaining)) {
      if (!shouldContinue()) break;
      const file = Path.join(canonicalRoot, name);
      let stat;
      try {
        stat = await FS.lstat(file);
      } catch {
        partial = true;
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink()) {
        partial = true;
        continue;
      }
      try {
        if ((await FS.realpath(file)) !== file) {
          partial = true;
          continue;
        }
      } catch {
        partial = true;
        continue;
      }
      detected = true;
      files.push(file);
    }
  }
  if (files.length === 0 || !shouldContinue()) return { records: [], detected, partial };
  const result = await runOpenCodeReader(files, shouldContinue);
  return {
    records: result.records,
    detected: detected || result.detected,
    partial: partial || result.partial,
  };
}

export { readOpenCodeUsageBatch } from "./externalUsage.opencode.batch.ts";
export type {
  OpenCodeBatchCheckpoint,
  OpenCodeUsageBatchResult,
} from "./externalUsage.opencode.batch.ts";

export { closeOpenCodeBatchWorker } from "./externalUsage.opencode.batchClient.ts";
