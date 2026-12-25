import { Effect, Layer, Option, Ref, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";

import {
  TextGenerationError,
  type CursorModelSelection,
  type CursorSettings,
} from "@bigbud/contracts";
import { sanitizeBranchFragment, sanitizeFeatureBranchName } from "@bigbud/shared/git";

import {
  applyCursorAcpModelSelection,
  cursorBinaryPath,
  withCursorAcpRuntime,
} from "../../provider/acp/CursorAcpSupport.ts";
import { resolveCursorHost } from "../../provider/Layers/Cursor/Provider.host.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  buildThreadElevatorSummaryPrompt,
  buildThreadTitlePrompt,
} from "../Prompts.ts";
import {
  type ThreadElevatorSummaryGenerationResult,
  type ThreadTitleGenerationResult,
  type TextGenerationShape,
  type MetadataTextGenerationAttempt,
  TextGeneration,
} from "../Services/TextGeneration.ts";
import {
  sanitizeCommitSubject,
  sanitizeElevatorSummary,
  sanitizePrTitle,
  sanitizeThreadTitle,
} from "../Utils.ts";
import {
  CURSOR_TIMEOUT_MS,
  type CursorTextGenerationOperation,
  DEFAULT_CURSOR_SETTINGS,
  extractJsonObjectString,
  isTextGenerationError,
  mapCursorTextGenerationError,
} from "./CursorTextGeneration.helpers.ts";
import { makeGeneratePromptSuggestion } from "./TextGeneration.promptSuggestion.ts";
import { makeGenerateDictationCleanup, makeGenerateSpokenSummary } from "./TextGeneration.voice.ts";

export interface CursorTextGenerationOptions {
  /** Bound on one request, agent spawn through output; tests shorten it. */
  readonly timeoutMs?: number;
}

const makeCursorTextGeneration = Effect.fn("makeCursorTextGeneration")(function* (
  options: CursorTextGenerationOptions = {},
) {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverSettingsService = yield* Effect.service(ServerSettingsService);
  const timeoutMs = options.timeoutMs ?? CURSOR_TIMEOUT_MS;

  const loadCursorSettings = Effect.map(
    serverSettingsService.getSettings,
    (settings) => settings.providers.cursor,
  ).pipe(Effect.catch(() => Effect.succeed(DEFAULT_CURSOR_SETTINGS)));

  // `DecodingServices: never` keeps the return requirement-free, so a resource that escapes the
  // agent's scope (such as a `Scope` from the calling fiber) fails to compile instead of leaking.
  const runCursorJson = Effect.fn("runCursorJson")(function* <
    S extends Schema.Top & { readonly DecodingServices: never },
  >({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    modelSelection,
    cursorSettings,
    metadataAttempt,
  }: {
    operation: CursorTextGenerationOperation;
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: CursorModelSelection;
    cursorSettings: CursorSettings;
    metadataAttempt?: MetadataTextGenerationAttempt;
  }): Effect.fn.Return<S["Type"], TextGenerationError> {
    // The agent lives only inside `withCursorAcpRuntime`: its scope closes (killing the agent's
    // process group) on success, failure, timeout and interruption.
    const host = yield* resolveCursorHost(cursorBinaryPath(cursorSettings), commandSpawner);
    const { promptResult, rawResult } = yield* withCursorAcpRuntime(
      {
        host,
        cursorSettings,
        childProcessSpawner: commandSpawner,
        cwd,
        clientInfo: { name: "bigbud-git-text", version: "0.0.0" },
      },
      (runtime) =>
        Effect.gen(function* () {
          const outputRef = yield* Ref.make("");
          yield* runtime.handleSessionUpdate((notification) => {
            const update = notification.update;
            if (update.sessionUpdate !== "agent_message_chunk") {
              return Effect.void;
            }
            const content = update.content;
            if (content.type !== "text") {
              return Effect.void;
            }
            return Ref.update(outputRef, (current) => current + content.text);
          });

          yield* runtime.start();
          yield* Effect.ignore(runtime.setMode("ask"));
          yield* applyCursorAcpModelSelection({
            runtime,
            model: modelSelection.model,
            modelOptions: modelSelection.options,
            host,
            mapError: ({ cause, configId, step }) =>
              mapCursorTextGenerationError(
                operation,
                step === "set-config-option"
                  ? `Failed to set Cursor ACP config option "${configId}" for text generation.`
                  : "Failed to set Cursor ACP base model for text generation.",
                cause,
              ),
          });

          if (metadataAttempt) yield* metadataAttempt.beforeDispatch();
          const promptResult = yield* runtime
            .prompt({ prompt: [{ type: "text", text: prompt }] })
            .pipe(
              Effect.mapError((cause) =>
                mapCursorTextGenerationError(operation, "Grok Build request failed.", cause),
              ),
            );
          return { promptResult, rawResult: (yield* Ref.get(outputRef)).trim() };
        }),
    ).pipe(
      Effect.mapError((cause) =>
        isTextGenerationError(cause)
          ? cause
          : mapCursorTextGenerationError(
              operation,
              "Failed to start Cursor ACP runtime for text generation.",
              cause,
            ),
      ),
      Effect.timeoutOption(timeoutMs),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({
                operation,
                detail: "Grok Build request timed out.",
              }),
            ),
          onSome: (value) => Effect.succeed(value),
        }),
      ),
    );

    if (metadataAttempt && promptResult.stopReason === "cancelled")
      return yield* new TextGenerationError({
        operation,
        detail: "Grok Build request was cancelled.",
        metadataOutcome: "cancelled",
      });
    if (!rawResult) {
      return yield* new TextGenerationError({
        operation,
        detail:
          promptResult.stopReason === "cancelled"
            ? "Grok Build request was cancelled."
            : "Grok Build returned empty output.",
        ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
      });
    }

    return yield* Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson))(
      extractJsonObjectString(rawResult),
    ).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        Effect.fail(
          new TextGenerationError({
            operation,
            detail: "Grok Build returned invalid structured output.",
            cause,
            ...(metadataAttempt ? { metadataOutcome: "failed" as const } : {}),
          }),
        ),
      ),
      Effect.mapError((cause) =>
        isTextGenerationError(cause)
          ? cause
          : mapCursorTextGenerationError(operation, "Cursor ACP text generation failed.", cause),
      ),
    );
  });

  const generateCommitMessage: TextGenerationShape["generateCommitMessage"] = Effect.fn(
    "CursorTextGeneration.generateCommitMessage",
  )(function* (input) {
    const { prompt, outputSchema } = buildCommitMessagePrompt({
      branch: input.branch,
      stagedSummary: input.stagedSummary,
      stagedPatch: input.stagedPatch,
      includeBranch: input.includeBranch === true,
      ...(input.skillContent !== undefined ? { skillContent: input.skillContent } : {}),
    });

    if (input.modelSelection.provider !== "cursor") {
      return yield* new TextGenerationError({
        operation: "generateCommitMessage",
        detail: "Invalid model selection.",
      });
    }

    const generated = yield* runCursorJson({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      cursorSettings: yield* loadCursorSettings,
    });

    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    };
  });

  const generatePrContent: TextGenerationShape["generatePrContent"] = Effect.fn(
    "CursorTextGeneration.generatePrContent",
  )(function* (input) {
    const { prompt, outputSchema } = buildPrContentPrompt({
      baseBranch: input.baseBranch,
      headBranch: input.headBranch,
      commitSummary: input.commitSummary,
      diffSummary: input.diffSummary,
      diffPatch: input.diffPatch,
    });

    if (input.modelSelection.provider !== "cursor") {
      return yield* new TextGenerationError({
        operation: "generatePrContent",
        detail: "Invalid model selection.",
      });
    }

    const generated = yield* runCursorJson({
      operation: "generatePrContent",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      cursorSettings: yield* loadCursorSettings,
    });

    return {
      title: sanitizePrTitle(generated.title),
      body: generated.body.trim(),
    };
  });

  const generateBranchName: TextGenerationShape["generateBranchName"] = Effect.fn(
    "CursorTextGeneration.generateBranchName",
  )(function* (input) {
    const { prompt, outputSchema } = buildBranchNamePrompt({
      message: input.message,
      attachments: input.attachments,
    });

    if (input.modelSelection.provider !== "cursor") {
      return yield* new TextGenerationError({
        operation: "generateBranchName",
        detail: "Invalid model selection.",
      });
    }

    const generated = yield* runCursorJson({
      operation: "generateBranchName",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      cursorSettings: yield* loadCursorSettings,
    });

    return {
      branch: sanitizeBranchFragment(generated.branch),
    };
  });

  const generateThreadTitle: TextGenerationShape["generateThreadTitle"] = Effect.fn(
    "CursorTextGeneration.generateThreadTitle",
  )(function* (input) {
    const { prompt, outputSchema } = buildThreadTitlePrompt({
      message: input.message,
      attachments: input.attachments,
    });

    if (input.modelSelection.provider !== "cursor") {
      return yield* new TextGenerationError({
        operation: "generateThreadTitle",
        detail: "Invalid model selection.",
      });
    }

    const generated = yield* runCursorJson({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      prompt,
      outputSchemaJson: outputSchema,
      modelSelection: input.modelSelection,
      cursorSettings: input.metadataAttempt?.providerSettings.cursor ?? (yield* loadCursorSettings),
      ...(input.metadataAttempt ? { metadataAttempt: input.metadataAttempt } : {}),
    });

    return {
      title: sanitizeThreadTitle(generated.title),
    } satisfies ThreadTitleGenerationResult;
  });

  const generateThreadElevatorSummary: TextGenerationShape["generateThreadElevatorSummary"] =
    Effect.fn("CursorTextGeneration.generateThreadElevatorSummary")(function* (input) {
      const { prompt, outputSchema } = buildThreadElevatorSummaryPrompt({
        transcript: input.transcript,
        attachments: input.attachments,
      });

      if (input.modelSelection.provider !== "cursor") {
        return yield* new TextGenerationError({
          operation: "generateThreadElevatorSummary",
          detail: "Invalid model selection.",
        });
      }

      const generated = yield* runCursorJson({
        operation: "generateThreadElevatorSummary",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
        cursorSettings:
          input.metadataAttempt?.providerSettings.cursor ?? (yield* loadCursorSettings),
        ...(input.metadataAttempt ? { metadataAttempt: input.metadataAttempt } : {}),
      });

      return {
        summary: sanitizeElevatorSummary(generated.summary),
      } satisfies ThreadElevatorSummaryGenerationResult;
    });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateThreadElevatorSummary,
    generatePromptSuggestion: makeGeneratePromptSuggestion({
      provider: "cursor",
      run: ({ outputSchema, ...args }) =>
        Effect.gen(function* () {
          return yield* runCursorJson({
            ...args,
            operation: "generatePromptSuggestion",
            outputSchemaJson: outputSchema,
            cursorSettings: yield* loadCursorSettings,
          });
        }),
    }),
    // Same limits as every Cursor generation: "ask" (read-only) mode, no client fs/terminal, no
    // permission handler, in the caller's empty private folder.
    generateSpokenSummary: makeGenerateSpokenSummary("cursor", ({ outputSchema, ...args }) =>
      Effect.flatMap(loadCursorSettings, (cursorSettings) =>
        runCursorJson({ ...args, outputSchemaJson: outputSchema, cursorSettings }),
      ),
    ),
    generateDictationCleanup: makeGenerateDictationCleanup("cursor", ({ outputSchema, ...args }) =>
      Effect.flatMap(loadCursorSettings, (cursorSettings) =>
        runCursorJson({ ...args, outputSchemaJson: outputSchema, cursorSettings }),
      ),
    ),
  } satisfies TextGenerationShape;
});

export const makeCursorTextGenerationLive = (options?: CursorTextGenerationOptions) =>
  Layer.effect(TextGeneration, makeCursorTextGeneration(options));

export const CursorTextGenerationLive = makeCursorTextGenerationLive();
