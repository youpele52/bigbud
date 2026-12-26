import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelSelection } from "@bigbud/contracts";
import { Effect, Schema } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { effectiveTextGenerationModel } from "../git/Layers/InternalTextGeneration.effective.ts";
import { TextGeneration } from "../git/Services/TextGeneration.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import {
  CLEANUP_TIMEOUT_MS,
  SUMMARY_TIMEOUT_MS,
  type VoiceTextGeneration,
} from "./cleanupAdapter.ts";

// A model that has not answered by this point gives way to the next in the chain, leaving it
// the rest of the caller's budget.
const SUMMARY_FALLBACK_AFTER_MS = Math.round(SUMMARY_TIMEOUT_MS * 0.55);
const CLEANUP_FALLBACK_AFTER_MS = Math.round(CLEANUP_TIMEOUT_MS * 0.55);

const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

/** A fresh empty folder (mode 0700), so no workspace or file reaches the model. */
async function inPrivateFolder<A>(run: (cwd: string) => Promise<A>): Promise<A> {
  const cwd = await mkdtemp(path.join(tmpdir(), "bigbud-voice-"));
  try {
    return await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Voice on the shared text generation chain, run with this layer's services. */
export const makeVoiceTextGeneration = Effect.gen(function* () {
  const textGeneration = yield* TextGeneration;
  const settings = yield* ServerSettingsService;
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const run = <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) =>
    runPromise(effect, { signal });
  const unavailable = Effect.fail(new Error("Voice text generation is unavailable"));
  // The router picks the real candidates; like other callers, pass the chain's first model.
  const startModel = (successful: ModelSelection | null) =>
    settings.getSettings.pipe(
      Effect.flatMap((current) =>
        effectiveTextGenerationModel(current.textGenerationModelSelection, successful),
      ),
      Effect.orElseSucceed(() => null),
    );
  const generation: VoiceTextGeneration = {
    effectiveModel: () => runPromise(startModel(null)),
    // One primary-key read of the thread's recorded successful model.
    threadModel: (threadId) =>
      sql._tag === "None"
        ? Promise.resolve(null)
        : runPromise(
            sql.value<{ json: string | null }>`
              SELECT successful_model_json AS json FROM thread_metadata_generation_state
              WHERE thread_id = ${threadId}`.pipe(
              Effect.map((rows) => {
                const decoded = rows[0]?.json ? decodeSelection(rows[0].json) : undefined;
                return decoded?._tag === "Some" ? decoded.value : null;
              }),
              Effect.orElseSucceed(() => null),
            ),
          ),
    summarize: ({ text, successful, signal }) =>
      inPrivateFolder((cwd) =>
        run(
          Effect.gen(function* () {
            const modelSelection = yield* startModel(successful);
            if (!modelSelection || !textGeneration.generateSpokenSummary) return yield* unavailable;
            const result = yield* textGeneration.generateSpokenSummary({
              cwd,
              text,
              successfulModelSelection: successful,
              modelSelection,
              fallbackAfterMs: SUMMARY_FALLBACK_AFTER_MS,
            });
            return result.summary;
          }),
          signal,
        ),
      ),
    cleanup: ({ text, candidates, signal }) =>
      inPrivateFolder((cwd) =>
        run(
          Effect.gen(function* () {
            const modelSelection = yield* startModel(null);
            if (!modelSelection || !textGeneration.generateDictationCleanup)
              return yield* unavailable;
            const result = yield* textGeneration.generateDictationCleanup({
              cwd,
              text,
              candidates,
              modelSelection,
              fallbackAfterMs: CLEANUP_FALLBACK_AFTER_MS,
            });
            return result.dropIds;
          }),
          signal,
        ),
      ),
  };
  return generation;
});
