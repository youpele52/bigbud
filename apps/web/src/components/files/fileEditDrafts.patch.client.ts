/**
 * E4d: runs patch jobs in the patch worker (a Vite `?worker`), or inline where workers
 * don't exist (unit tests) or the worker failed. The worker keeps the base's bytes, so a base
 * is sent once per draft and base hash; if the worker lost it, the job is sent again with it.
 *
 * @module fileEditDrafts.patch.client
 */
import {
  runPatchJob,
  type BaseCache,
  type PatchJob,
  type PatchJobResult,
} from "./fileEditDrafts.patch.core";
import type { PatchWorkerRequest } from "./fileEditDrafts.patch.worker";

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, (result: PatchJobResult) => void>();
/** The base hash the worker holds for each draft key. */
const sentBase = new Map<string, string>();
const inlineCache: BaseCache = new Map();

function failAll(): void {
  for (const resolve of pending.values()) resolve({ kind: "needBase" });
  pending.clear();
  sentBase.clear();
}

/** The patch worker, started once (`?worker`, as the diff worker pool is); null: run inline. */
async function patchWorker(): Promise<Worker | null> {
  if (worker !== undefined) return worker;
  if (typeof Worker === "undefined") return (worker = null);
  try {
    const { default: PatchWorker } = await import("./fileEditDrafts.patch.worker.ts?worker");
    if (worker !== undefined) return worker;
    const started = new PatchWorker();
    started.addEventListener(
      "message",
      (event: MessageEvent<{ id: number; result: PatchJobResult }>) => {
        const resolve = pending.get(event.data.id);
        pending.delete(event.data.id);
        resolve?.(event.data.result);
      },
    );
    started.addEventListener("error", () => {
      // Fall back to running inline from now on; jobs in flight are asked again.
      started.terminate();
      worker = null;
      failAll();
    });
    worker = started;
  } catch {
    worker = null;
  }
  return worker;
}

function post(target: Worker, job: PatchJob, signal: AbortSignal | undefined) {
  const id = nextId++;
  return new Promise<PatchJobResult>((resolve) => {
    pending.set(id, resolve);
    const onAbort = () =>
      target.postMessage({ type: "cancel", id } satisfies PatchWorkerRequest, []);
    signal?.addEventListener("abort", onAbort, { once: true });
    target.postMessage({ type: "run", id, job } satisfies PatchWorkerRequest, []);
  });
}

/** Where patch jobs run now (tests and diagnostics): `pending` until the first job. */
export function patchJobRunner(): "worker" | "inline" | "pending" {
  return worker === undefined ? "pending" : worker ? "worker" : "inline";
}

/** Runs `job` off the main thread when possible; `signal` cancels a superseded job. */
export async function runDraftPatchJob(
  job: Omit<PatchJob, "baseContents"> & { readonly baseContents: string },
  signal?: AbortSignal,
): Promise<PatchJobResult> {
  const target = await patchWorker();
  if (!target) return runPatchJob(job, inlineCache, () => signal?.aborted === true);
  const holds = sentBase.get(job.key) === job.baseHash;
  let result = await post(target, holds ? { ...job, baseContents: undefined } : job, signal);
  if (result.kind === "needBase") {
    const retry = await patchWorker();
    if (!retry) return runPatchJob(job, inlineCache, () => signal?.aborted === true);
    result = await post(retry, job, signal);
  }
  if (result.kind !== "needBase") sentBase.set(job.key, job.baseHash);
  return result;
}
