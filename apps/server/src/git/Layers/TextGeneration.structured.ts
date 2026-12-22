import { Effect, type Schema } from "effect";
import { TextGenerationError, type ModelSelection } from "@bigbud/contracts";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@bigbud/shared/git";
import {
  type TextGenerationShape,
  type MetadataTextGenerationAttempt,
} from "../Services/TextGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  buildThreadElevatorSummaryPrompt,
  buildThreadTitlePrompt,
} from "../Prompts.ts";
import {
  sanitizeCommitSubject,
  sanitizeElevatorSummary,
  sanitizePrTitle,
  sanitizeThreadTitle,
} from "../Utils.ts";
import { makeGeneratePromptSuggestion } from "./TextGeneration.promptSuggestion.ts";
export interface StructuredRequest<P extends ModelSelection["provider"], S extends Schema.Top> {
  readonly operation: keyof TextGenerationShape;
  readonly cwd: string;
  readonly prompt: string;
  readonly outputSchema: S;
  readonly modelSelection: Extract<ModelSelection, { provider: P }>;
  readonly metadataAttempt?: MetadataTextGenerationAttempt;
}
export type StructuredRunner<P extends ModelSelection["provider"]> = <S extends Schema.Top>(
  input: StructuredRequest<P, S>,
) => Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]>;

/** All six operations share existing prompts, schema decoding and output normalization. */
export function makeStructuredTextGeneration<P extends ModelSelection["provider"]>(
  provider: P,
  run: StructuredRunner<P>,
): TextGenerationShape {
  const generate = <S extends Schema.Top>(
    operation: keyof TextGenerationShape,
    input: {
      cwd: string;
      modelSelection: { provider: string };
      metadataAttempt?: MetadataTextGenerationAttempt;
    },
    prompt: { prompt: string; outputSchema: S },
  ) =>
    input.modelSelection.provider !== provider
      ? Effect.fail(new TextGenerationError({ operation, detail: "Invalid model selection." }))
      : run({
          ...prompt,
          operation,
          cwd: input.cwd,
          modelSelection: input.modelSelection as Extract<ModelSelection, { provider: P }>,
          ...(input.metadataAttempt ? { metadataAttempt: input.metadataAttempt } : {}),
        });
  return {
    generateCommitMessage: (input) =>
      generate(
        "generateCommitMessage",
        input,
        buildCommitMessagePrompt({ ...input, includeBranch: input.includeBranch === true }),
      ).pipe(
        Effect.map((result) => ({
          subject: sanitizeCommitSubject(result.subject),
          body: result.body.trim(),
          ...("branch" in result && typeof result.branch === "string"
            ? { branch: sanitizeFeatureBranchName(result.branch) }
            : {}),
        })),
      ),
    generatePrContent: (input) =>
      generate("generatePrContent", input, buildPrContentPrompt(input)).pipe(
        Effect.map((result) => ({
          title: sanitizePrTitle(result.title),
          body: result.body.trim(),
        })),
      ),
    generateBranchName: (input) =>
      generate("generateBranchName", input, buildBranchNamePrompt(input)).pipe(
        Effect.map((result) => ({ branch: sanitizeBranchFragment(result.branch) })),
      ),
    generateThreadTitle: (input) =>
      generate("generateThreadTitle", input, buildThreadTitlePrompt(input)).pipe(
        Effect.map((result) => ({ title: sanitizeThreadTitle(result.title) })),
      ),
    generateThreadElevatorSummary: (input) =>
      generate(
        "generateThreadElevatorSummary",
        input,
        buildThreadElevatorSummaryPrompt(input),
      ).pipe(Effect.map((result) => ({ summary: sanitizeElevatorSummary(result.summary) }))),
    generatePromptSuggestion: makeGeneratePromptSuggestion({
      provider: provider,
      run: (input) => run({ ...input, operation: "generatePromptSuggestion" }),
    }),
  };
}
