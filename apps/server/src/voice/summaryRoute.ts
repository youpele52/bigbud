import type { ServerSettings } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import type { SummaryTurn } from "./cleanupChannel.ts";
import type { SummaryOriginResolver } from "./summaryOrigin.ts";
import { awaitSummary, isPlainSummary } from "./summary.ts";

export interface SummaryFallback {
  readonly resolve: SummaryOriginResolver;
  readonly localFingerprint?: (selection: ModelSelection) => string | null;
  readonly generate: (
    model: ModelSelection,
    text: string,
    signal: AbortSignal,
    turn: SummaryTurn,
  ) => Promise<string>;
}

interface SummaryRequest {
  readonly settings: ServerSettings | undefined;
  readonly fingerprint: string | null;
  readonly fallback: SummaryFallback | undefined;
  readonly turn: SummaryTurn | undefined;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly local: (
    signal: AbortSignal,
    fingerprint: string | null,
    override?: ModelSelection,
  ) => Promise<string | null>;
}

// Only the explicitly configured local model and the verified author of this
// reply are eligible. Never ask a general-purpose provider router to pick one.
export async function routeVoiceSummary({
  settings,
  fingerprint,
  fallback,
  turn,
  text,
  signal,
  local,
}: SummaryRequest): Promise<string> {
  signal.throwIfAborted();
  const preference = settings?.textGenerationModelSelection;
  if (fingerprint) {
    // Reserve part of the shared 15s deadline when a fallback is permitted.
    const primary =
      turn && fallback ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : signal;
    const result = await awaitSummary(primary, () => local(primary, fingerprint)).catch(() => null);
    signal.throwIfAborted();
    if (!primary.aborted && isPlainSummary(result)) return result;
  }
  if (!turn || !fallback || !settings) throw new Error("Summary unavailable");
  const origin = await awaitSummary(signal, () => fallback.resolve({ ...turn, text }));
  signal.throwIfAborted();
  if (!origin || !settings.providers[origin.provider].enabled)
    throw new Error("Unverified summary origin");
  // The pinned primary is always Codex/Ollama, where an omitted tag means :latest.
  if (
    fingerprint &&
    preference?.provider === "codex" &&
    origin.provider === "codex" &&
    preference.model.replace(/:latest$/, "") === origin.model.replace(/:latest$/, "")
  ) {
    throw new Error("Summary model already attempted");
  }
  const pinned = fallback.localFingerprint?.(origin);
  const result = pinned
    ? await awaitSummary(signal, () => local(signal, pinned, origin))
    : await awaitSummary(signal, () => fallback.generate(origin, text, signal, turn));
  signal.throwIfAborted();
  if (!isPlainSummary(result)) throw new Error("Invalid summary response");
  return result.trim();
}
