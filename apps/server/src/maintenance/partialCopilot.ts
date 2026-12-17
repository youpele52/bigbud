import { constants } from "node:fs";
import { lstat, open, readdir, rename } from "node:fs/promises";
import Path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import {
  readRuntimeState,
  runtimeOwnerAlive,
  withCopilotRuntimeLock,
} from "@bigbud/shared/copilotRuntime.storage";
import { copilotRuntimeRoot } from "@bigbud/shared/copilotRuntime.paths";
import { readCopilotJob } from "../provider/Layers/Copilot/Runtime.jobs.ts";
import { localCopilotRelease } from "../provider/Layers/Copilot/Runtime.discovery.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stagingName = /^([1-9]\d*)-([a-f0-9-]{36})$/;
const markerName = ".bigbud-partial.json";
const maxMarkerBytes = 2048;

interface PartialMarker {
  readonly kind: "bigbud.copilot.partial.v1";
  readonly jobId: string;
  readonly pid: number;
  readonly version: string;
  readonly target: string;
  readonly integrity: string;
  readonly archiveBytes: number;
}

interface Candidate {
  readonly directory: string;
  readonly archive: string;
  readonly receiptId: string;
  readonly version: string;
}

export interface CopilotPartialReceipt {
  readonly receiptId: string;
  readonly jobId: string;
  readonly version: string;
}

function isMarker(value: unknown): value is PartialMarker {
  if (!value || typeof value !== "object") return false;
  const marker = value as PartialMarker;
  return (
    marker.kind === "bigbud.copilot.partial.v1" &&
    uuid.test(marker.jobId) &&
    Number.isSafeInteger(marker.pid) &&
    marker.pid > 0 &&
    typeof marker.version === "string" &&
    typeof marker.target === "string" &&
    typeof marker.integrity === "string" &&
    Number.isSafeInteger(marker.archiveBytes) &&
    marker.archiveBytes > 0
  );
}

async function readMarker(path: string): Promise<unknown> {
  try {
    if (!(await lstat(path)).isFile()) return undefined;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxMarkerBytes) return undefined;
      const bytes = Buffer.alloc(maxMarkerBytes + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead > maxMarkerBytes) return undefined;
      return JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

async function candidateFor(root: string, jobId: string): Promise<Candidate | undefined> {
  if (!uuid.test(jobId)) return undefined;
  const job = await withCopilotRuntimeLock(root, () => readCopilotJob(root));
  const raw = await readRuntimeState(root, ".job.json");
  if (!raw || typeof raw !== "object" || !job) return undefined;
  const record = raw as { pid?: unknown; job?: unknown };
  if (
    !record.job ||
    typeof record.job !== "object" ||
    !Number.isSafeInteger(record.pid) ||
    job.id !== jobId ||
    job.operation !== "install" ||
    job.phase !== "error" ||
    (record.job as { phase?: unknown }).phase !== "error" ||
    runtimeOwnerAlive(record.pid as number)
  )
    return undefined;

  const release = localCopilotRelease();
  if (job.version !== release.version) return undefined;
  const staging = Path.join(root, ".staging");
  if (!(await lstat(staging).catch(() => undefined))?.isDirectory()) return undefined;
  const matches: Candidate[] = [];
  for (const entry of await readdir(staging, { withFileTypes: true })) {
    const name = stagingName.exec(entry.name);
    if (!name || !entry.isDirectory() || Number(name[1]) !== record.pid) continue;
    const directory = Path.join(staging, entry.name);
    const directoryInfo = await lstat(directory);
    if (!directoryInfo.isDirectory()) continue;
    const value = await readMarker(Path.join(directory, markerName));
    if (!isMarker(value)) continue;
    if (
      value.jobId !== jobId ||
      value.pid !== record.pid ||
      value.version !== release.version ||
      value.target !== release.target ||
      value.integrity !== release.integrity ||
      value.archiveBytes !== release.archiveBytes
    )
      continue;
    const archive = Path.join(directory, "runtime.tgz");
    const archiveInfo = await lstat(archive).catch(() => undefined);
    if (
      !archiveInfo?.isFile() ||
      archiveInfo.isSymbolicLink() ||
      archiveInfo.nlink !== 1 ||
      archiveInfo.size < 1 ||
      archiveInfo.size >= release.archiveBytes
    )
      continue;
    matches.push({
      directory,
      archive,
      receiptId: `copilot-partial-${createHash("sha256")
        .update(
          JSON.stringify([
            jobId,
            entry.name,
            archiveInfo.dev,
            archiveInfo.ino,
            archiveInfo.size,
            archiveInfo.mtimeMs,
            release.integrity,
          ]),
        )
        .digest("hex")
        .slice(0, 48)}`,
      version: release.version,
    });
  }
  if (matches.length > 1)
    throw new Error("Ambiguous Copilot partial ownership; refusing quarantine.");
  return matches[0];
}

/** Returns an opaque receipt only for a dead, failed, current managed installer job. */
export async function inspectCopilotOwnedPartial(
  jobId: string,
  root = copilotRuntimeRoot(),
): Promise<CopilotPartialReceipt | undefined> {
  if (!(await lstat(root).catch(() => undefined))?.isDirectory()) return undefined;
  return withCopilotRuntimeLock(
    root,
    async () => {
      const candidate = await candidateFor(root, jobId);
      return candidate
        ? { receiptId: candidate.receiptId, jobId, version: candidate.version }
        : undefined;
    },
    undefined,
    true,
  );
}

/** Moves only the exact installer-owned archive; it never recursively deletes or accepts paths. */
export async function quarantineCopilotOwnedPartial(input: {
  readonly jobId: string;
  readonly receiptId: string;
  readonly root?: string;
  readonly authorize: () => Promise<boolean>;
}): Promise<{ readonly state: "quarantined" | "rejected"; readonly receiptId?: string }> {
  const root = input.root ?? copilotRuntimeRoot();
  if (!(await lstat(root).catch(() => undefined))?.isDirectory()) return { state: "rejected" };
  return withCopilotRuntimeLock(
    root,
    async () => {
      const candidate = await candidateFor(root, input.jobId);
      if (!candidate || candidate.receiptId !== input.receiptId) return { state: "rejected" };
      if (!(await input.authorize())) return { state: "rejected" };
      const target = Path.join(candidate.directory, `.quarantined-${randomUUID()}.partial`);
      await rename(candidate.archive, target);
      return { state: "quarantined", receiptId: candidate.receiptId };
    },
    undefined,
    true,
  );
}
