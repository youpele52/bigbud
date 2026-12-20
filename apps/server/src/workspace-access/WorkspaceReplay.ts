import { createHash } from "node:crypto";
import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";
import type { CodexDynamicToolCallResult } from "../codex/codexAppServerManager.types.ts";

const unsettled = new WeakSet<CodexDynamicToolCallResult>();
export const response = (success: boolean, value: unknown): CodexDynamicToolCallResult => {
  const result: CodexDynamicToolCallResult = {
    success,
    contentItems: [{ type: "inputText", text: JSON.stringify(value) }],
  };
  if (
    !success &&
    value &&
    typeof value === "object" &&
    (("kind" in value && value.kind === "outcome-unknown") ||
      ("status" in value && (value.status === "unknown" || value.status === "dispatched")))
  )
    unsettled.add(result);
  return result;
};
export const unavailable = () =>
  response(false, {
    status: "unavailable",
    message: "No authorized file operation is available for this turn.",
  });
export const expired = () =>
  response(false, {
    status: "expired",
    message: "The previous result is no longer available. No operation was repeated.",
  });

type Call = Parameters<CodexDestinationDispatcher>[1];
export function invocationDigest(call: Call) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        call.tool,
        Object.entries(call.arguments).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ]),
    )
    .digest("hex");
}

/** Never persist previews or file contents. A duplicate waits on the in-flight call
 * or returns its bounded original response, only after fresh grant validation. */
export function makeWorkspaceReplay(signal: AbortSignal) {
  const cache = new Map<
    string,
    { digest: string; value: Promise<CodexDynamicToolCallResult>; size?: number }
  >();
  let bytes = 0;
  signal.addEventListener(
    "abort",
    () => {
      cache.clear();
      bytes = 0;
    },
    { once: true },
  );
  return async (id: string, digest: string, run: () => Promise<CodexDynamicToolCallResult>) => {
    if (signal.aborted) return unavailable();
    const prior = cache.get(id);
    if (prior) {
      if (prior.digest !== digest) return unavailable();
      const result = await prior.value;
      return signal.aborted ? unavailable() : structuredClone(result);
    }
    if (cache.size >= 64) {
      const completed = [...cache].find(([, entry]) => entry.size !== undefined);
      if (!completed) return unavailable();
      cache.delete(completed[0]);
      bytes -= completed[1].size ?? 0;
    }
    const value = Promise.resolve().then(run).catch(unavailable);
    cache.set(id, { digest, value });
    const result = await value;
    if (signal.aborted) return unavailable();
    // The durable receipt may be confirmed by an owner status response after
    // this attempt. Coalesce in-flight calls but reconsult SQL for uncertainty.
    if (unsettled.has(result)) {
      cache.delete(id);
      return structuredClone(result);
    }
    const size = Buffer.byteLength(JSON.stringify(result));
    bytes += size;
    cache.set(id, { digest, value, size });
    for (const [key, entry] of cache) {
      if (bytes <= 2 * 1024 * 1024 && cache.size <= 64) break;
      if (entry.size === undefined) continue;
      bytes -= entry.size;
      cache.delete(key);
    }
    return structuredClone(result);
  };
}
