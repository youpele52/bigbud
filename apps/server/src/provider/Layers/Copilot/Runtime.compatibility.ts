import { statSync } from "node:fs";
import {
  INCOMPATIBLE_COPILOT_MESSAGE,
  type CopilotRuntimeCompatibility,
} from "@bigbud/contracts/server/copilotRuntime";
import { packagedCopilotVersion } from "./Runtime.executable.ts";

/** The SDK's own negotiation is the source of truth; no version range is hard-coded here. */
const PROTOCOL_MISMATCH = "SDK protocol version mismatch";
const MAX_CAUSE_DEPTH = 8;
const MAX_RECORDS = 32;

const records = new Map<string, { stamp: string | null; value: "compatible" | "incompatible" }>();

/**
 * A replaced executable at the same path must not inherit the old classification. npm's JS loader
 * is identical across releases, so its owning package version is part of the stamp.
 */
function fileStamp(path: string): string | null {
  try {
    const file = statSync(path);
    const version = path.endsWith(".js") ? (packagedCopilotVersion(path) ?? "") : "";
    return `${file.mtimeMs}:${file.size}:${version}`;
  } catch {
    return null;
  }
}

/** True when `error`, or any error in its `cause` chain, is the SDK's protocol mismatch. */
export function isCopilotProtocolMismatch(error: unknown): boolean {
  let current = error;
  for (
    let depth = 0;
    current !== undefined && current !== null && depth < MAX_CAUSE_DEPTH;
    depth++
  ) {
    const message =
      current instanceof Error ? current.message : typeof current === "string" ? current : "";
    if (message.includes(PROTOCOL_MISMATCH)) return true;
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

export function recordCopilotCompatibility(
  path: string,
  value: "compatible" | "incompatible",
): void {
  if (records.size >= MAX_RECORDS && !records.has(path)) records.clear();
  records.set(path, { stamp: fileStamp(path), value });
}

/** `unknown` until a client has started the runtime at `path` (consumers treat it as compatible). */
export function copilotCompatibility(path: string | null | undefined): CopilotRuntimeCompatibility {
  if (!path) return "unknown";
  const record = records.get(path);
  if (!record) return "unknown";
  if (record.stamp !== fileStamp(path)) {
    records.delete(path);
    return "unknown";
  }
  return record.value;
}

/** Carries what the failed start launched, read from its package manifest when one exists. */
export class IncompatibleCopilotRuntimeError extends Error {
  readonly path: string | undefined;
  readonly version: string | undefined;
  constructor(path: string | undefined, cause: unknown) {
    super(INCOMPATIBLE_COPILOT_MESSAGE, { cause });
    this.name = "IncompatibleCopilotRuntimeError";
    this.path = path;
    this.version = path ? packagedCopilotVersion(path) : undefined;
  }
}

/** Test seam: the cache is process-wide. */
export function resetCopilotCompatibility(): void {
  records.clear();
}

/**
 * Starts a Copilot client and classifies the runtime it launched. A protocol mismatch becomes the
 * shared user-facing message (the raw SDK error stays as `cause`); other errors pass through.
 */
export async function startCopilotRuntimeChecked(
  start: () => Promise<void>,
  path: string | undefined,
): Promise<void> {
  try {
    await start();
  } catch (cause) {
    if (!isCopilotProtocolMismatch(cause)) throw cause;
    if (path) recordCopilotCompatibility(path, "incompatible");
    throw new IncompatibleCopilotRuntimeError(path, cause);
  }
  if (path) recordCopilotCompatibility(path, "compatible");
}
