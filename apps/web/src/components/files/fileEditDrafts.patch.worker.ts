/**
 * E4d: patch saves off the main thread. Encoding, the multi-edit diff, SHA-256 and base64 of a
 * large draft run here; the base's bytes stay cached in the worker between autosaves. A job is
 * cancelled when a newer edit supersedes it (checked between steps).
 *
 * @module fileEditDrafts.patch.worker
 */
import { runPatchJob, type BaseCache, type PatchJob } from "./fileEditDrafts.patch.core";

export type PatchWorkerRequest =
  | { readonly type: "run"; readonly id: number; readonly job: PatchJob }
  | { readonly type: "cancel"; readonly id: number };

const cache: BaseCache = new Map();
const cancelled = new Set<number>();
const scope = self as unknown as {
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<PatchWorkerRequest>) => void,
  ) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

scope.addEventListener("message", (event) => {
  const message = event.data;
  if (message.type === "cancel") {
    cancelled.add(message.id);
    return;
  }
  void runPatchJob(message.job, cache, () => cancelled.has(message.id))
    .catch((cause: unknown) => ({
      kind: "refused" as const,
      message: cause instanceof Error ? cause.message : String(cause),
    }))
    .then((result) => {
      cancelled.delete(message.id);
      const inserted = result.kind === "patch" ? result.inserted : undefined;
      // The inserted bytes move to the main thread instead of being copied.
      const whole =
        inserted && inserted.byteOffset === 0 && inserted.byteLength === inserted.buffer.byteLength;
      scope.postMessage({ id: message.id, result }, whole ? [inserted.buffer as ArrayBuffer] : []);
    });
});
