/**
 * Provider-agnostic voice operations. Each tool-free provider reuses its own structured JSON
 * runner; the prompt, model check and result shape live here once.
 *
 * @module TextGeneration.voice
 */
import { type ModelSelection, TextGenerationError } from "@bigbud/contracts";
import { Effect, type Schema } from "effect";

import {
  buildDictationCleanupPrompt,
  buildSpokenSummaryPrompt,
  type DictationCleanupOutput,
  type SpokenSummaryOutput,
} from "../Prompts.voice.ts";
import type { TextGenerationShape } from "../Services/TextGeneration.ts";

type Selection<P extends ModelSelection["provider"]> = Extract<ModelSelection, { provider: P }>;
type Runner<P extends ModelSelection["provider"], S extends Schema.Top> = (args: {
  readonly operation: "generateSpokenSummary" | "generateDictationCleanup";
  readonly cwd: string;
  readonly prompt: string;
  readonly outputSchema: S;
  readonly modelSelection: Selection<P>;
}) => Effect.Effect<S["Type"], TextGenerationError>;

const invalid = (operation: string) =>
  new TextGenerationError({ operation, detail: "Invalid model selection." });

export function makeGenerateSpokenSummary<P extends ModelSelection["provider"]>(
  provider: P,
  run: Runner<P, typeof SpokenSummaryOutput>,
): NonNullable<TextGenerationShape["generateSpokenSummary"]> {
  return Effect.fn("TextGeneration.generateSpokenSummary")(function* (request) {
    if (request.modelSelection.provider !== provider)
      return yield* invalid("generateSpokenSummary");
    const generated = yield* run({
      operation: "generateSpokenSummary",
      cwd: request.cwd,
      ...buildSpokenSummaryPrompt(request.text),
      modelSelection: request.modelSelection as Selection<P>,
    });
    return { summary: generated.summary.trim() };
  });
}

export function makeGenerateDictationCleanup<P extends ModelSelection["provider"]>(
  provider: P,
  run: Runner<P, typeof DictationCleanupOutput>,
): NonNullable<TextGenerationShape["generateDictationCleanup"]> {
  return Effect.fn("TextGeneration.generateDictationCleanup")(function* (request) {
    if (request.modelSelection.provider !== provider)
      return yield* invalid("generateDictationCleanup");
    const generated = yield* run({
      operation: "generateDictationCleanup",
      cwd: request.cwd,
      ...buildDictationCleanupPrompt(request.text, request.candidates),
      modelSelection: request.modelSelection as Selection<P>,
    });
    return { dropIds: generated.dropIds };
  });
}
