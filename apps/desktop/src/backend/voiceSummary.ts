import { createHash, randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { backendCleanupGeneration, requestBackendCleanupChannel } from "./backendCleanupChannel";

const MAX_INPUT_BYTES = 32 * 1024;
const MAX_OUTPUT_SCALARS = 600;

export type SummaryLease = { binding: string; ticket: string; generation: number };

export function localSummaryOwner(owner: WebContents) {
  try {
    return !owner.isDestroyed() && !new URL(owner.getURL()).searchParams.has("backend");
  } catch {
    return false;
  }
}

// Only an opaque binding leaves main. The inherited channel pins the settings
// epoch at registration, before any assistant text exists.
export async function beginVoiceSummary(
  turn: string,
  job: string,
  signal: AbortSignal,
): Promise<SummaryLease | null> {
  const binding = createHash("sha256")
    .update(JSON.stringify([turn, job, randomUUID()]))
    .digest("hex");
  const generation = backendCleanupGeneration();
  const ticket = await requestBackendCleanupChannel("summary-begin", { binding }, signal).catch(
    () => null,
  );
  return !signal.aborted && typeof ticket === "string" && ticket.length === 36
    ? { binding, ticket, generation }
    : null;
}

/** Request a summary from the privately inherited, locally verified voice backend. */
export async function requestVoiceSummary(
  text: string,
  signal: AbortSignal,
  lease: SummaryLease,
): Promise<string> {
  if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES)
    throw new Error("Voice summary input is too large");
  if (signal.aborted || lease.generation !== backendCleanupGeneration())
    throw new Error("Voice summary request cancelled");
  const value = await requestBackendCleanupChannel(
    "summary",
    { text, binding: lease.binding, ticket: lease.ticket },
    signal,
  );
  if (
    signal.aborted ||
    lease.generation !== backendCleanupGeneration() ||
    typeof value !== "string" ||
    value.trim().length === 0 ||
    Array.from(value).length > MAX_OUTPUT_SCALARS
  )
    throw new Error("Voice summary unavailable");
  return value.trim();
}
