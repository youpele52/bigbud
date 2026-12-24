/**
 * Provider-agnostic AI terminal command suggestion. Each provider reuses its own structured
 * JSON runner; the prompt, the model check and the result shape live here once.
 *
 * @module TextGeneration.terminalCommand
 */
import { type ModelSelection, TextGenerationError } from "@bigbud/contracts";
import { Effect } from "effect";

import {
  buildTerminalCommandSuggestionPrompt,
  type TerminalCommandSuggestionOutput,
} from "../Prompts.terminalCommand.ts";
import type { TextGenerationShape } from "../Services/TextGeneration.ts";

export const TERMINAL_COMMAND_SUGGESTION_OPERATION = "generateTerminalCommandSuggestion" as const;

type Selection<P extends ModelSelection["provider"]> = Extract<ModelSelection, { provider: P }>;

/**
 * Some models (Claude Haiku) put the whole answer object in `command` as a string. Takes its
 * inner `command` once; anything else is returned unchanged for the usual validation.
 */
export function unwrapTerminalCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return command;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null || !("command" in parsed)) return command;
    return typeof parsed.command === "string" ? parsed.command : command;
  } catch {
    return command;
  }
}

export function makeGenerateTerminalCommandSuggestion<P extends ModelSelection["provider"]>(input: {
  readonly provider: P;
  readonly run: (args: {
    readonly cwd: string;
    readonly prompt: string;
    readonly outputSchema: typeof TerminalCommandSuggestionOutput;
    readonly modelSelection: Selection<P>;
  }) => Effect.Effect<{ readonly command: string }, TextGenerationError>;
}): NonNullable<TextGenerationShape["generateTerminalCommandSuggestion"]> {
  return Effect.fn("TextGeneration.generateTerminalCommandSuggestion")(function* (request) {
    if (request.modelSelection.provider !== input.provider) {
      return yield* new TextGenerationError({
        operation: TERMINAL_COMMAND_SUGGESTION_OPERATION,
        detail: "Invalid model selection.",
      });
    }
    const { prompt, outputSchema } = buildTerminalCommandSuggestionPrompt(request.context);
    const generated = yield* input.run({
      cwd: request.cwd,
      prompt,
      outputSchema,
      modelSelection: request.modelSelection as Selection<P>,
    });
    return { command: unwrapTerminalCommand(generated.command) };
  });
}
