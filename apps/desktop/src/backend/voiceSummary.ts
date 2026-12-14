import { requestBackendCleanupChannel } from "./backendCleanupChannel";

const MAX_INPUT_BYTES = 32 * 1024;
const MAX_OUTPUT_SCALARS = 600;

/** Request a summary from the privately inherited, locally verified voice backend. */
export async function requestVoiceSummary(text: string, signal: AbortSignal): Promise<string> {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_INPUT_BYTES)
    throw new Error("Voice summary input is too large");
  if (signal.aborted) throw new Error("Voice summary request cancelled");
  const value = await requestBackendCleanupChannel("summary", { text }, signal);
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    Array.from(value).length > MAX_OUTPUT_SCALARS
  )
    throw new Error("Voice summary unavailable");
  return value.trim();
}
