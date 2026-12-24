import { randomUUID } from "node:crypto";
import { lstat, rm, writeFile } from "node:fs/promises";
import Path from "node:path";
import * as Schema from "effect/Schema";
import { CopilotRuntimeJob } from "@bigbud/contracts/server/copilotRuntime";
import { installCopilotRuntime } from "./Runtime.install.ts";
import { localCopilotRelease } from "./Runtime.discovery.ts";
import {
  activeCopilotLeases,
  readRuntimeState,
  runtimeOwnerAlive,
  withCopilotRuntimeLock,
  writeRuntimeState,
} from "@bigbud/shared/copilotRuntime.storage";
import { uninstallCopilotRuntime } from "./Runtime.lifecycle.ts";
import { readManagedCopilotVersion } from "@bigbud/shared/copilotRuntime.paths";

const Record = Schema.Struct({
  pid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(2147483647)),
  job: CopilotRuntimeJob,
  /** Set when the user dismisses this finished job's notice; a new job starts undismissed. */
  dismissed: Schema.optionalKey(Schema.Boolean),
});
const decode = Schema.decodeUnknownSync(Record);
type MutableJob = { -readonly [K in keyof CopilotRuntimeJob]: CopilotRuntimeJob[K] };
const activeJobs = new Set<string>();
export const runtimeJobBusy = (job: CopilotRuntimeJob | null) =>
  job !== null && ["downloading", "verifying", "installing"].includes(job.phase);

/** Call under the short transaction lock. A crashed job is visible, never silently restarted. */
async function readCopilotRecord(root: string): Promise<typeof Record.Type | null> {
  const raw = await readRuntimeState(root, ".job.json");
  if (raw === undefined) return null;
  const record = decode(raw);
  if (
    runtimeJobBusy(record.job) &&
    (!runtimeOwnerAlive(record.pid) ||
      (record.pid === process.pid && !activeJobs.has(record.job.id)))
  ) {
    const job: CopilotRuntimeJob = {
      ...record.job,
      phase: "error",
      error:
        "Copilot setup was interrupted. Retry to start a new download; the previous runtime is preserved.",
    };
    const recovered = { ...record, job };
    await writeRuntimeState(root, ".job.json", recovered);
    return recovered;
  }
  return record;
}

/** Call under the short transaction lock. Includes dismissed jobs; admission still needs them. */
export async function readCopilotJob(root: string): Promise<CopilotRuntimeJob | null> {
  return (await readCopilotRecord(root))?.job ?? null;
}

/** Call under the short transaction lock. What status reports: dismissed outcomes stay hidden. */
export async function readVisibleCopilotJob(root: string): Promise<CopilotRuntimeJob | null> {
  const record = await readCopilotRecord(root);
  return record && !record.dismissed ? record.job : null;
}

/** Persists dismissal of the current finished job, so reloads and restarts keep it hidden. */
export async function dismissCopilotJob(root: string, id: string): Promise<void> {
  await withCopilotRuntimeLock(root, async () => {
    const record = await readCopilotRecord(root);
    if (record?.job.id !== id || runtimeJobBusy(record.job))
      throw new Error("Only a finished Copilot runtime operation can be dismissed.");
    if (!record.dismissed)
      await writeRuntimeState(root, ".job.json", { ...record, dismissed: true });
  });
}

async function update(root: string, job: CopilotRuntimeJob) {
  await withCopilotRuntimeLock(root, async () => {
    if ((await readCopilotJob(root))?.id === job.id)
      await writeRuntimeState(root, ".job.json", { pid: process.pid, job });
  });
}

/** Starts once in server ownership; renderer disconnects and status polling do not cancel it. */
export async function startCopilotJob(
  root: string,
  uninstall: boolean,
  admission?: {
    readonly authorize: () => Promise<boolean>;
    readonly writesStopped: () => boolean;
    readonly retry?: { readonly originalId: string; readonly bind: (id: string) => Promise<void> };
  },
): Promise<boolean> {
  const release = localCopilotRelease();
  const job = await withCopilotRuntimeLock(root, async () => {
    if (admission && (!(await admission.authorize()) || admission.writesStopped())) return null;
    const current = await readCopilotJob(root);
    if (
      admission?.retry &&
      (current?.id !== admission.retry.originalId ||
        current.phase !== "error" ||
        current.operation !== "install" ||
        current.version !== release.version)
    )
      return null;
    if (runtimeJobBusy(current)) {
      if (admission) return null;
      throw new Error("Another Copilot runtime operation is already in progress.");
    }
    if (admission && (await activeCopilotLeases(root)) > 0) return null;
    const reuse =
      !uninstall &&
      readManagedCopilotVersion(root, `${release.version}/${release.target}`) !== undefined;
    const job: MutableJob = {
      operation: uninstall ? "uninstall" : "install",
      id: randomUUID(),
      phase: uninstall || reuse ? "installing" : "downloading",
      version: release.version,
      transferredBytes: 0,
      totalBytes: uninstall || reuse ? 0 : release.archiveBytes,
      error: null,
    };
    if (admission?.retry) await admission.retry.bind(job.id);
    if (admission?.writesStopped()) return null;
    await writeRuntimeState(root, ".onboarding.json", true);
    activeJobs.add(job.id);
    try {
      await writeRuntimeState(root, ".job.json", { pid: process.pid, job });
    } catch (error) {
      activeJobs.delete(job.id);
      throw error;
    }
    return job;
  });
  if (!job) return false;
  const run = async () => {
    const controller = new AbortController();
    const cancelFile = Path.join(root, `.cancel-${job.id}`);
    let pending = Promise.resolve();
    let last = 0;
    const cancelTimer = setInterval(() => {
      void lstat(cancelFile)
        .then(() => controller.abort())
        .catch(() => undefined);
    }, 250);
    cancelTimer.unref();
    try {
      if (uninstall) {
        await uninstallCopilotRuntime(root);
        job.phase = "uninstalled";
      } else {
        await installCopilotRuntime({
          root,
          release,
          jobId: job.id,
          signal: controller.signal,
          onProgress: (progress) => {
            if (progress.phase === "downloading" && Date.now() - last < 250) return;
            last = Date.now();
            Object.assign(job, progress);
            const snapshot = { ...job };
            pending = pending.then(() => update(root, snapshot));
            // Observe early rejection while keeping it available to the final await.
            void pending.catch(() => undefined);
          },
        });
        job.phase = "installed";
      }
      await pending;
    } catch (error) {
      await pending.catch(() => undefined);
      job.phase = controller.signal.aborted ? "cancelled" : "error";
      job.error = controller.signal.aborted
        ? null
        : error instanceof Error
          ? error.message.slice(0, 2048)
          : String(error).slice(0, 2048);
    } finally {
      clearInterval(cancelTimer);
      try {
        await rm(cancelFile, { force: true });
        await update(root, job);
      } finally {
        activeJobs.delete(job.id);
      }
    }
  };
  void run().catch((error) =>
    console.error("[copilot-runtime] Could not persist runtime job outcome", error),
  );
  return true;
}

export async function cancelCopilotJob(root: string, id: string | undefined): Promise<void> {
  await withCopilotRuntimeLock(root, async () => {
    const job = await readCopilotJob(root);
    if (!id || !/^[a-f0-9-]{36}$/.test(id) || job?.id !== id || job.phase !== "downloading")
      throw new Error("Only the current Copilot download can be cancelled.");
    await writeFile(Path.join(root, `.cancel-${id}`), "", { flag: "wx", mode: 0o600 }).catch(
      (error) => {
        if (error.code !== "EEXIST") throw error;
      },
    );
  });
}
