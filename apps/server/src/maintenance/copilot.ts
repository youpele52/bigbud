import { inspectCopilotOwnedPartial } from "./partialCopilot.ts";
import { activeVersionVerified } from "./health.ts";
import { lstat } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { copilotRuntimeRoot } from "@bigbud/shared/copilotRuntime.paths";
import { withCopilotRuntimeLock } from "@bigbud/shared/copilotRuntime.storage";
import { readCopilotJob, runtimeJobBusy } from "../provider/Layers/Copilot/Runtime.jobs.ts";
import type { Owner } from "./owner.ts";
import { managedCopilot } from "./inventory.ts";
import { notice } from "./operations.ts";

// Observe the installer journal independently of its initiating renderer.
export async function observeCopilot(owner: Owner) {
  const root = copilotRuntimeRoot();
  if (!(await lstat(root).catch(() => null))?.isDirectory()) return;
  const job = await withCopilotRuntimeLock(root, () => readCopilotJob(root));
  if (!job || job.operation !== "install") return;
  const { sql, events } = owner;
  const id = `copilot:${job.id}`;
  const [prior] = await Effect.runPromise(
    sql<{ phase: string }>`SELECT phase FROM maintenance_receipts WHERE id=${id}`,
  );
  if (prior?.phase === job.phase) return;
  const row = await managedCopilot(await Effect.runPromise(owner.serverSettings.getSettings));
  const verified =
    job.phase === "installed" && (await activeVersionVerified(owner, row, job.version));
  const [retry] = await Effect.runPromise(
    sql`SELECT 1 FROM maintenance_copilot_retries WHERE job_id=${job.id}`,
  );
  const error = job.phase === "error";
  const partial =
    error && !retry && row.program.installer === "bigbud managed"
      ? await inspectCopilotOwnedPartial(job.id).catch(() => undefined)
      : undefined;
  const message = verified
    ? "Copilot updated"
    : error
      ? "Copilot couldn’t update"
      : job.phase === "cancelled"
        ? "Copilot download cancelled"
        : runtimeJobBusy(job)
          ? "Updating Copilot"
          : "Copilot installation needs verification";
  const commitNotice = await events.prepare(
    notice(
      row,
      `${id}:${job.phase}`,
      verified ? "success" : error && !retry ? "error" : runtimeJobBusy(job) ? "info" : "warning",
      message,
      verified ? `Verified Copilot ${job.version}.` : "See Maintenance for status.",
    ),
    {
      installationId: "copilot",
      partialReceipt: partial?.receiptId,
      owner: row.evidence,
      version: job.version,
      phase: job.phase,
      bytes: job.transferredBytes,
      total: job.totalBytes,
    },
  );
  await Effect.runPromise(
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO maintenance_receipts(id,phase,version,updated) VALUES(${id},${job.phase},${job.version},${Date.now()}) ON CONFLICT(id) DO UPDATE SET phase=excluded.phase,updated=excluded.updated`;
        if (retry && (error || job.phase === "cancelled"))
          yield* sql`UPDATE maintenance_copilot_retries SET failed=1 WHERE job_id=${job.id}`;
        yield* commitNotice;
      }),
    ),
  );
}
