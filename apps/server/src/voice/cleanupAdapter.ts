import { createHmac, randomBytes } from "node:crypto";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";

import type { ServerSettingsShape } from "../ws/serverSettings.ts";
import type { CleanupCandidate, CleanupChannelHandlers } from "./cleanupChannel.ts";
import { isPlainSummary, NoTextGenerationModelError } from "./summary.ts";

const secret = randomBytes(32);
const maxInputBytes = 8 * 1024;
const maxSummaryInputBytes = 32 * 1024;
const maxCandidates = 32;
/** The desktop inserts local text 8 s after asking, including its destination round trip. */
export const CLEANUP_TIMEOUT_MS = 7_000;
/** Room for the full chain (set model, recent model, thread model) on CLI providers. */
export const SUMMARY_TIMEOUT_MS = 40_000;

/**
 * Voice goes through the shared text generation chain: the set model, else the model most
 * recently successful in any thread, then this thread's own last success. Only the text and
 * fixed instructions are sent.
 */
export interface VoiceTextGeneration {
  /** The model the chain starts with now, or null when none exists yet. */
  readonly effectiveModel: () => Promise<ModelSelection | null>;
  readonly threadModel: (threadId: string) => Promise<ModelSelection | null>;
  readonly summarize: (input: {
    readonly text: string;
    readonly successful: ModelSelection | null;
    readonly signal: AbortSignal;
  }) => Promise<string>;
  readonly cleanup: (input: {
    readonly text: string;
    readonly candidates: ReadonlyArray<CleanupCandidate>;
    readonly signal: AbortSignal;
  }) => Promise<ReadonlyArray<number>>;
}

interface Services {
  readonly settings: Pick<ServerSettingsShape, "currentSnapshot" | "onSnapshotChange">;
  readonly generation: VoiceTextGeneration;
}

const fingerprintOf = (setting: ModelSelection | "automatic") =>
  createHmac("sha256", secret).update(JSON.stringify(setting)).digest("hex");

export function createVoiceCleanupAdapter({
  settings,
  generation,
}: Services): CleanupChannelHandlers & { close: () => void } {
  let epoch = 0;
  let summary: AbortController | undefined;
  const currentIdentity = () => {
    const settingsNow = settings.currentSnapshot?.()?.settings;
    return JSON.stringify([settingsNow?.textGenerationModelSelection, settingsNow?.providers]);
  };
  let previous = currentIdentity();
  // A settings change invalidates registered summaries and cleanup consent.
  const syncIdentity = () => {
    const next = currentIdentity();
    if (previous !== next) {
      epoch++;
      previous = next;
      summary?.abort();
    }
  };
  const unsubscribe = settings.onSnapshotChange?.(syncIdentity);
  const getDestination = async (signal?: AbortSignal) => {
    const model = await generation.effectiveModel();
    if (!model || signal?.aborted) return null;
    // Consent follows the user's choice (a set model, or Automatic) rather than whichever
    // model Automatic resolves to today, so chatting on another model does not revoke it.
    const setting = settings.currentSnapshot?.()?.settings.textGenerationModelSelection;
    return { label: model.model, fingerprint: fingerprintOf(setting ?? "automatic") };
  };

  return {
    summaryEpoch: () => {
      syncIdentity();
      return epoch;
    },
    close: () => {
      summary?.abort();
      unsubscribe?.();
    },
    getDestination,
    requestCleanup: async (input, signal) => {
      if (
        Buffer.byteLength(input.text, "utf8") > maxInputBytes ||
        input.candidates.length === 0 ||
        input.candidates.length > maxCandidates
      )
        throw new Error("Invalid cleanup request");
      // Consent names the set model (or Automatic); changing that setting needs fresh consent.
      if ((await getDestination(signal))?.fingerprint !== input.fingerprint)
        throw new Error("Cleanup consent expired");
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(CLEANUP_TIMEOUT_MS)]);
      const ids = await generation.cleanup({
        text: input.text,
        candidates: input.candidates,
        signal: bounded,
      });
      const allowed = new Set(input.candidates.map((candidate) => candidate.id));
      if (
        !Array.isArray(ids) ||
        ids.length > allowed.size ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => typeof id === "number" && allowed.has(id))
      )
        throw new Error("Invalid cleanup edits");
      if (bounded.aborted) throw new Error("Cleanup cancelled");
      return [...ids];
    },
    requestSummary: async (text, signal, _fingerprint, turn) => {
      if (
        summary ||
        signal.aborted ||
        typeof text !== "string" ||
        !text.trim() ||
        Buffer.byteLength(text) > maxSummaryInputBytes
      )
        throw new Error("Invalid or busy summary request");
      summary = new AbortController();
      try {
        const bounded = AbortSignal.any([
          signal,
          summary.signal,
          AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
        ]);
        const successful = turn
          ? await generation.threadModel(turn.threadId).catch(() => null)
          : null;
        if (!successful && !(await generation.effectiveModel()))
          throw new NoTextGenerationModelError();
        const result = await generation.summarize({ text, successful, signal: bounded });
        bounded.throwIfAborted();
        if (!isPlainSummary(result)) throw new Error("Invalid summary response");
        return result.trim();
      } finally {
        summary = undefined;
      }
    },
  };
}
